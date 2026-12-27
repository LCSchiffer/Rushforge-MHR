import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { User } from '@supabase/supabase-js';
import { Image } from 'expo-image';
import * as Sharing from 'expo-sharing';
import ViewShot from 'react-native-view-shot';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { supabase } from './supabase';

const CARDS_DATA_URL =
  'https://raw.githubusercontent.com/LCSchiffer/mhr-card-data/refs/heads/main/cards.json';
const CARDS_CACHE_KEY = 'rushforge-cards-cache-v1';

const MAX_URL_DECK_LEN = 4000;
const MAX_BACKUP_LEN = 500_000;
const MAX_DECK_NAME_LEN = 60;
const MAX_NOTES_LEN = 1000;
const MAX_DECKS = 100;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeHttpsUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\//i.test(url.trim());
}

type Card = {
  id: string;
  baseId: string;
  name: string;
  characterName: string;
  setCode: string;
  cardType: 'Character' | 'RushPoint';
  color: string;
  rarity: string;
  level?: number;
  power?: number;
  range?: string;
  feature?: string;
  effectText?: string;
  imageUrl: string;
};

type Deck = {
  id: string;
  name: string;
  cards: Record<string, number>;
  coverUrl?: string;
  notes?: string;
};

type SortKey = 'ID' | 'LV_ASC' | 'LV_DESC' | 'PWR_DESC' | 'RARITY';

let CARD_MAP = new Map<string, Card>();
let BASE_ID_MAP = new Map<string, Card>();
let PRINTINGS_BY_BASE = new Map<string, Card[]>();

function rebuildCardIndexes(cards: Card[]) {
  const nextCardMap = new Map<string, Card>();
  const nextBaseIdMap = new Map<string, Card>();
  const nextPrintings = new Map<string, Card[]>();

  for (const c of cards) {
    nextCardMap.set(c.id, c);
    const key = c.baseId.toUpperCase();
    if (!nextBaseIdMap.has(key)) nextBaseIdMap.set(key, c);
    const list = nextPrintings.get(c.baseId) || [];
    list.push(c);
    nextPrintings.set(c.baseId, list);
  }

  CARD_MAP = nextCardMap;
  BASE_ID_MAP = nextBaseIdMap;
  PRINTINGS_BY_BASE = nextPrintings;
}

const IMAGE_HEADERS = { Referer: 'https://www.marvelherorush.com/' };
const getImageSource = (uri: string) =>
  Platform.OS === 'web' ? { uri } : { uri, headers: IMAGE_HEADERS };

const COLOR_HEX: Record<string, string> = {
  Red: '#ef4444',
  Blue: '#3b82f6',
  Yellow: '#eab308',
  Green: '#22c55e',
  Purple: '#a855f7',
  Orange: '#f97316',
};

const RARITY_RANK: Record<string, number> = {
  SEC: 10,
  UR: 9,
  MR: 8,
  SR: 7,
  PR: 6,
  R: 5,
  U: 4,
  C: 3,
  RP: 2,
};

type DeckStore = {
  decks: Deck[];
  collection: Record<string, number>;
  createDeck: (name?: string, initialCards?: Record<string, number>) => string;
  duplicateDeck: (deckId: string) => string | null;
  renameDeck: (deckId: string, name: string) => void;
  setDeckCover: (deckId: string, imageUrl: string) => void;
  setDeckNotes: (deckId: string, notes: string) => void;
  deleteDeck: (deckId: string) => void;
  addCardToDeck: (deckId: string, card: Card) => string | null;
  removeCardFromDeck: (deckId: string, cardId: string) => void;
  clearDeck: (deckId: string) => void;
  updateOwned: (cardId: string, delta: number) => void;
  restoreBackup: (decks: Deck[], collection: Record<string, number>) => void;
};

const useDeckStore = create<DeckStore>()(
  persist(
    (set, get) => ({
      decks: [],
      collection: {},
      createDeck: (name, initialCards = {}) => {
        const id = `deck-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const num = get().decks.length + 1;
        const deckName = (name?.trim() || `Deck ${num}`).slice(0, MAX_DECK_NAME_LEN);
        set((s) => ({
          decks: [...s.decks, { id, name: deckName, cards: initialCards, notes: '' }],
        }));
        return id;
      },
      duplicateDeck: (deckId) => {
        const orig = get().decks.find((d) => d.id === deckId);
        if (!orig) return null;
        const id = `deck-${Date.now()}`;
        set((s) => ({
          decks: [
            ...s.decks,
            {
              ...orig,
              id,
              name: `${orig.name} (Copy)`.slice(0, MAX_DECK_NAME_LEN),
              cards: { ...orig.cards },
            },
          ],
        }));
        return id;
      },
      renameDeck: (deckId, name) =>
        set((s) => ({
          decks: s.decks.map((d) =>
            d.id === deckId ? { ...d, name: name.slice(0, MAX_DECK_NAME_LEN) } : d
          ),
        })),
      setDeckCover: (deckId, imageUrl) =>
        set((s) => ({
          decks: s.decks.map((d) => (d.id === deckId ? { ...d, coverUrl: imageUrl } : d)),
        })),
      setDeckNotes: (deckId, notes) =>
        set((s) => ({
          decks: s.decks.map((d) =>
            d.id === deckId ? { ...d, notes: notes.slice(0, MAX_NOTES_LEN) } : d
          ),
        })),
      deleteDeck: (deckId) =>
        set((s) => ({
          decks: s.decks.filter((d) => d.id !== deckId),
        })),
      addCardToDeck: (deckId, card) => {
        const { decks } = get();
        const target = decks.find((d) => d.id === deckId);
        if (!target) return 'Deck not found';

        if (card.cardType === 'Character' && card.color) {
          const existingColors = new Set<string>();
          for (const id of Object.keys(target.cards)) {
            const c = CARD_MAP.get(id);
            if (c && c.cardType === 'Character' && c.color) {
              existingColors.add(c.color);
            }
          }
          if (existingColors.size >= 2 && !existingColors.has(card.color)) {
            return `Max 2 colors per deck (${Array.from(existingColors).join(' / ')})`;
          }
        }

        const currentByBase = Object.entries(target.cards).reduce((sum, [id, qty]) => {
          const c = CARD_MAP.get(id);
          return c && c.baseId === card.baseId ? sum + qty : sum;
        }, 0);

        const maxCopies = card.cardType === 'RushPoint' ? 9 : 3;
        if (currentByBase >= maxCopies) {
          return `Max ${maxCopies} copies of ${card.baseId} reached`;
        }

        set({
          decks: decks.map((d) =>
            d.id === deckId
              ? { ...d, cards: { ...d.cards, [card.id]: (d.cards[card.id] || 0) + 1 } }
              : d
          ),
        });
        return null;
      },
      removeCardFromDeck: (deckId, cardId) => {
        set((s) => ({
          decks: s.decks.map((d) => {
            if (d.id !== deckId) return d;
            const next = { ...d.cards };
            if (!next[cardId]) return d;
            if (next[cardId] <= 1) delete next[cardId];
            else next[cardId] -= 1;
            return { ...d, cards: next };
          }),
        }));
      },
      clearDeck: (deckId) =>
        set((s) => ({
          decks: s.decks.map((d) => (d.id === deckId ? { ...d, cards: {} } : d)),
        })),
      updateOwned: (cardId, delta) =>
        set((s) => {
          const current = (s.collection || {})[cardId] || 0;
          const nextVal = Math.max(0, current + delta);
          const nextCol = { ...(s.collection || {}) };
          if (nextVal === 0) delete nextCol[cardId];
          else nextCol[cardId] = nextVal;
          return { collection: nextCol };
        }),
      restoreBackup: (decks, collection) =>
        set({
          decks: Array.isArray(decks) ? decks : [],
          collection: collection && typeof collection === 'object' ? collection : {},
        }),
    }),
    {
      name: 'rushforge-decks-v1',
      storage: createJSONStorage(() => AsyncStorage),
    }
  )
);

function getDeckCounts(deck: Deck) {
  let main = 0;
  let rush = 0;
  let fallbackCover: string | null = null;
  for (const [id, qty] of Object.entries(deck.cards)) {
    const c = CARD_MAP.get(id);
    if (!c) continue;
    if (!fallbackCover) fallbackCover = c.imageUrl;
    if (c.cardType === 'RushPoint') rush += qty;
    else main += qty;
  }
  return { main, rush, coverUrl: deck.coverUrl || fallbackCover };
}

function getLegalityStatus(main: number, rush: number) {
  if (main === 50 && rush === 9) {
    return { label: '✓ Legal (50 + 9)', color: '#16a34a', bg: '#052e16' };
  }
  if (main > 50 || rush > 9) {
    return { label: `Over Limit (${main}/50 • ${rush}/9)`, color: '#f87171', bg: '#450a0a' };
  }
  return { label: `Incomplete (${main}/50 • ${rush}/9)`, color: '#fbbf24', bg: '#451a03' };
}

function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Hypergeometric probability of drawing at least 1 target card in `draws` cards
function calcAtLeastOneOdds(deckSize: number, targets: number, draws = 5): number {
  if (deckSize <= 0 || targets <= 0) return 0;
  const n = Math.min(draws, deckSize);
  if (targets >= deckSize - n + 1) return 100;
  let missProb = 1;
  for (let i = 0; i < n; i++) {
    missProb *= (deckSize - targets - i) / (deckSize - i);
  }
  return Math.round((1 - missProb) * 100);
}

function encodeDeckForUrl(deck: Deck): string {
  const payload = JSON.stringify({ n: deck.name, c: deck.cards });
  const b64 = btoa(unescape(encodeURIComponent(payload)));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeDeckFromUrl(encoded: string): { name: string; cards: Record<string, number> } | null {
  try {
    if (!encoded || encoded.length > MAX_URL_DECK_LEN) return null;
    let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const json = decodeURIComponent(escape(atob(b64)));
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed.c !== 'object' || Array.isArray(parsed.c)) return null;

    const validCards: Record<string, number> = {};
    for (const [id, qty] of Object.entries(parsed.c)) {
      if (UNSAFE_KEYS.has(id)) continue;
      const card = CARD_MAP.get(id);
      if (card && typeof qty === 'number' && Number.isFinite(qty) && qty > 0) {
        const maxCopies = card.cardType === 'RushPoint' ? 9 : 3;
        validCards[id] = Math.min(maxCopies, Math.floor(qty));
      }
    }
    if (Object.keys(validCards).length === 0) return null;
    const safeName =
      String(parsed.n || 'Shared Deck')
        .trim()
        .slice(0, MAX_DECK_NAME_LEN) || 'Shared Deck';
    return { name: safeName, cards: validCards };
  } catch {
    return null;
  }
}

function loadCorsImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

async function exportDeckToPngWeb(
  deckName: string,
  mainEntries: { card: Card; qty: number }[],
  rushEntries: { card: Card; qty: number }[],
  mainCount: number,
  rushCount: number,
  levelCurve: Record<string, number>,
  colorCounts: Record<string, number>
) {
  const cols = 6;
  const pad = 28;
  const gap = 14;
  const cardW = 160;
  const cardH = Math.round(cardW / 0.72);
  const canvasW = pad * 2 + cols * cardW + (cols - 1) * gap;

  const headerH = 92;
  const curveH = 110;
  const mainRows = Math.max(1, Math.ceil(mainEntries.length / cols));
  const rushRows = Math.max(1, Math.ceil(rushEntries.length / cols));
  const sectionHeaderH = 40;

  const mainSectionH = sectionHeaderH + (mainEntries.length ? mainRows * (cardH + gap) : 36);
  const rushSectionH = sectionHeaderH + (rushEntries.length ? rushRows * (cardH + gap) : 36);
  const canvasH = pad * 2 + headerH + curveH + mainSectionH + rushSectionH + 24;

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not supported');

  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, canvasW, canvasH);

  ctx.fillStyle = '#f8fafc';
  ctx.font = '800 30px system-ui, -apple-system, sans-serif';
  ctx.fillText(deckName || 'Untitled Deck', pad, pad + 32);

  const legality = getLegalityStatus(mainCount, rushCount);
  ctx.fillStyle = '#94a3b8';
  ctx.font = '600 15px system-ui, -apple-system, sans-serif';
  ctx.fillText(`RushForge  •  ${legality.label}`, pad, pad + 60);

  let chipX = canvasW - pad;
  ctx.font = '800 13px system-ui, -apple-system, sans-serif';
  for (const [color, count] of Object.entries(colorCounts).reverse()) {
    const label = `${color[0]} ${count}`;
    const chipW = ctx.measureText(label).width + 20;
    chipX -= chipW;
    drawRoundedRect(ctx, chipX, pad + 14, chipW, 28, 8);
    ctx.fillStyle = COLOR_HEX[color] || '#475569';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, chipX + 10, pad + 33);
    chipX -= 8;
  }

  const curveY = pad + headerH;
  drawRoundedRect(ctx, pad, curveY, canvasW - pad * 2, curveH - 14, 12);
  ctx.fillStyle = '#111827';
  ctx.fill();
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1;
  ctx.stroke();

  const curveKeys = Object.keys(levelCurve);
  const maxVal = Math.max(1, ...Object.values(levelCurve));
  const slotW = (canvasW - pad * 2 - 40) / curveKeys.length;
  curveKeys.forEach((lv, i) => {
    const count = levelCurve[lv] || 0;
    const cx = pad + 20 + i * slotW + slotW / 2;
    const barW = 24;
    const trackH = 44;
    const trackY = curveY + 26;

    if (count > 0) {
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '700 12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(count), cx, trackY - 6);
    }

    drawRoundedRect(ctx, cx - barW / 2, trackY, barW, trackH, 4);
    ctx.fillStyle = '#1e293b';
    ctx.fill();

    const fillH = Math.round((count / maxVal) * trackH);
    if (fillH > 0) {
      drawRoundedRect(ctx, cx - barW / 2, trackY + trackH - fillH, barW, fillH, 4);
      ctx.fillStyle = '#3b82f6';
      ctx.fill();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 12px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`Lv${lv}`, cx, trackY + trackH + 16);
  });
  ctx.textAlign = 'left';

  const allEntries = [...mainEntries, ...rushEntries];
  const loadedImages = await Promise.all(allEntries.map((e) => loadCorsImage(e.card.imageUrl)));
  const imgMap = new Map<string, HTMLImageElement | null>();
  allEntries.forEach((e, i) => imgMap.set(e.card.id, loadedImages[i]));

  const drawSection = (title: string, entries: { card: Card; qty: number }[], startY: number) => {
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 18px system-ui, -apple-system, sans-serif';
    ctx.fillText(title, pad, startY + 24);

    if (entries.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '500 14px system-ui, -apple-system, sans-serif';
      ctx.fillText('None', pad, startY + 52);
      return;
    }

    entries.forEach(({ card, qty }, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = pad + col * (cardW + gap);
      const y = startY + sectionHeaderH + row * (cardH + gap);

      ctx.save();
      drawRoundedRect(ctx, x, y, cardW, cardH, 10);
      ctx.clip();

      const img = imgMap.get(card.id);
      if (img) {
        ctx.drawImage(img, x, y, cardW, cardH);
      } else {
        ctx.fillStyle = '#111827';
        ctx.fillRect(x, y, cardW, cardH);
        ctx.fillStyle = COLOR_HEX[card.color] || '#3b82f6';
        ctx.fillRect(x, y, cardW, 8);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 13px system-ui, -apple-system, sans-serif';
        ctx.fillText(card.name.slice(0, 18), x + 10, y + 36);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '600 12px system-ui, -apple-system, sans-serif';
        ctx.fillText(`${card.baseId} • ${card.rarity}`, x + 10, y + 58);
        if (card.cardType === 'Character') {
          ctx.fillStyle = '#38bdf8';
          ctx.fillText(`Lv ${card.level ?? '-'}  |  ${card.power ?? '-'}`, x + 10, y + 82);
        }
      }
      ctx.restore();

      drawRoundedRect(ctx, x, y, cardW, cardH, 10);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const badgeLabel = `×${qty}`;
      ctx.font = '800 14px system-ui, -apple-system, sans-serif';
      const bw = Math.max(34, ctx.measureText(badgeLabel).width + 14);
      const bh = 24;
      drawRoundedRect(ctx, x + cardW - bw - 8, y + 8, bw, bh, 12);
      ctx.fillStyle = '#2563eb';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(badgeLabel, x + cardW - bw / 2 - 8, y + 25);
      ctx.textAlign = 'left';
    });
  };

  const mainY = curveY + curveH;
  drawSection(`Main Deck (${mainCount}/50)`, mainEntries, mainY);

  const rushY = mainY + mainSectionH + 12;
  drawSection(`Rush Points (${rushCount}/9)`, rushEntries, rushY);

  const safeName = (deckName || 'rushforge-deck')
    .replace(/[^a-z0-9-_]+/gi, '_')
    .toLowerCase();

  const dataUrl = canvas.toDataURL('image/png');
  const link = document.createElement('a');
  link.download = `${safeName}.png`;
  link.href = dataUrl;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export default function App() {
  const { width: windowWidth } = useWindowDimensions();
  const containerWidth = Math.min(windowWidth, 1280);
  const numColumns = windowWidth < 600 ? 3 : Math.max(4, Math.floor(containerWidth / 175));
  const gridGap = 8;
  const gridPadding = 8;
  const cardWidth = Math.floor(
    (containerWidth - gridPadding * 2 - gridGap * (numColumns - 1)) / numColumns
  );
  const cardHeight = Math.round(cardWidth / 0.72);
  const deckCardWidth = Math.floor(
    (containerWidth - 24 - gridGap * (numColumns - 1)) / numColumns
  );
  const deckCardHeight = Math.round(deckCardWidth / 0.72);

  // Remote Card Catalog State
  const [allCards, setAllCards] = useState<Card[]>([]);
  const [loadingCards, setLoadingCards] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const handledUrlDeckRef = useRef(false);

  const loadCardData = async () => {
    setLoadError(null);
    let hasCached = false;

    try {
      const cachedRaw = await AsyncStorage.getItem(CARDS_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as Card[];
        if (Array.isArray(cached) && cached.length > 0) {
          rebuildCardIndexes(cached);
          setAllCards(cached);
          setLoadingCards(false);
          hasCached = true;
        }
      }
    } catch {
      // Ignore cache read errors and fall back to network
    }

    try {
      const res = await fetch(CARDS_DATA_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const fresh = (await res.json()) as Card[];
      if (!Array.isArray(fresh) || fresh.length === 0) {
        throw new Error('Empty card catalog');
      }
      rebuildCardIndexes(fresh);
      setAllCards(fresh);
      setLoadingCards(false);
      AsyncStorage.setItem(CARDS_CACHE_KEY, JSON.stringify(fresh)).catch(() => {});
    } catch {
      if (!hasCached) {
        setLoadError('Could not load card catalog. Check your connection and try again.');
        setLoadingCards(false);
      }
    }
  };

  useEffect(() => {
    loadCardData();
  }, []);

  const [tab, setTab] = useState<'cards' | 'decks' | 'binder'>('cards');

  // Filters & Sort
  const [query, setQuery] = useState('');
  const [selectedSet, setSelectedSet] = useState('ALL');
  const [selectedColors, setSelectedColors] = useState<string[]>([]);
  const [selectedLevel, setSelectedLevel] = useState('ALL');
  const [selectedType, setSelectedType] = useState<'ALL' | 'Character' | 'RushPoint'>('ALL');
  const [selectedRarity, setSelectedRarity] = useState('ALL');
  const [selectedRange, setSelectedRange] = useState('ALL');
  const [sortBy, setSortBy] = useState<SortKey>('ID');
  const [hideAltArts, setHideAltArts] = useState(true);
  const [filtersExpanded, setFiltersExpanded] = useState(false);

  const toggleColor = (color: string) => {
    if (color === 'ALL') {
      setSelectedColors([]);
      return;
    }
    setSelectedColors((prev) =>
      prev.includes(color) ? prev.filter((c) => c !== color) : [...prev, color]
    );
  };

  // Deck Manager state
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [isAddingCards, setIsAddingCards] = useState(false);
  const [deckViewMode, setDeckViewMode] = useState<'grid' | 'list'>('grid');
  const deckShotRef = useRef<ViewShot | null>(null);

  // Modals & Toast
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [addToDeckModalCard, setAddToDeckModalCard] = useState<Card | null>(null);
  const [newDeckModalOpen, setNewDeckModalOpen] = useState(false);
  const [newDeckName, setNewDeckName] = useState('');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importName, setImportName] = useState('');
  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [backupRestoreText, setBackupRestoreText] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  // Auth & Cloud Sync state
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [syncNudgeDismissed, setSyncNudgeDismissed] = useState(false);
  const [infoModalTab, setInfoModalTab] = useState<'about' | 'privacy' | null>(null);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const cloudReadyRef = useRef(false);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Test Hand Simulator state
  const [testHandOpen, setTestHandOpen] = useState(false);
  const [simHand, setSimHand] = useState<Card[]>([]);
  const [simLibrary, setSimLibrary] = useState<Card[]>([]);

  const {
    decks,
    collection: rawCollection,
    createDeck,
    duplicateDeck,
    renameDeck,
    setDeckCover,
    setDeckNotes,
    deleteDeck,
    addCardToDeck,
    removeCardFromDeck,
    clearDeck,
    updateOwned,
    restoreBackup,
  } = useDeckStore();

  const collection = rawCollection || {};

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2400);
  };

  // Listen for Supabase Auth session changes
  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => {
      setAuthUser(data.session?.user ?? null);
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setAuthUser(session?.user ?? null);
    });
    return () => subscription.unsubscribe();
  }, []);

  // Load cloud data on sign-in (or upload local guest data on first sign-up)
  useEffect(() => {
    if (!supabase || !authUser) {
      cloudReadyRef.current = false;
      setSyncStatus('idle');
      return;
    }

    let cancelled = false;
    const loadCloudData = async () => {
      setSyncStatus('syncing');
      const { data, error } = await supabase!
        .from('user_data')
        .select('decks, collection')
        .eq('user_id', authUser.id)
        .maybeSingle();

      if (cancelled) return;
      if (error) {
        setSyncStatus('error');
        return;
      }

      if (data) {
        restoreBackup(
          Array.isArray(data.decks) ? (data.decks as Deck[]) : [],
          data.collection && typeof data.collection === 'object'
            ? (data.collection as Record<string, number>)
            : {}
        );
        setSyncStatus('synced');
      } else {
        const current = useDeckStore.getState();
        const { error: upsertErr } = await supabase!.from('user_data').upsert({
          user_id: authUser.id,
          decks: current.decks,
          collection: current.collection || {},
          updated_at: new Date().toISOString(),
        });
        if (!cancelled) {
          setSyncStatus(upsertErr ? 'error' : 'synced');
        }
      }
      cloudReadyRef.current = true;
    };

    loadCloudData();
    return () => {
      cancelled = true;
    };
  }, [authUser?.id]);

  // Auto-save decks & binder to Supabase (debounced)
  useEffect(() => {
    if (!supabase || !authUser || !cloudReadyRef.current) return;
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);

    setSyncStatus('syncing');
    syncTimerRef.current = setTimeout(async () => {
      const { error } = await supabase!.from('user_data').upsert({
        user_id: authUser.id,
        decks,
        collection,
        updated_at: new Date().toISOString(),
      });
      setSyncStatus(error ? 'error' : 'synced');
    }, 1200);

    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  }, [decks, collection, authUser?.id]);

  const handleAuthSubmit = async () => {
    if (!supabase) {
      setAuthError('Cloud accounts are not configured yet.');
      return;
    }
    const email = authEmail.trim();
    if (!email || !authPassword) {
      setAuthError('Please enter both email and password.');
      return;
    }
    if (authPassword.length < 6) {
      setAuthError('Password must be at least 6 characters.');
      return;
    }

    setAuthLoading(true);
    setAuthError(null);
    try {
      if (authMode === 'signup') {
        const { data, error } = await supabase.auth.signUp({ email, password: authPassword });
        if (error) {
          setAuthError(error.message);
        } else if (data.session) {
          setAuthEmail('');
          setAuthPassword('');
          setAuthModalOpen(false);
          showToast('Account created & synced!');
        } else {
          setAuthError('Check your email to confirm your account, then log in.');
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email,
          password: authPassword,
        });
        if (error) {
          setAuthError(error.message);
        } else {
          setAuthEmail('');
          setAuthPassword('');
          setAuthModalOpen(false);
          showToast('Signed in! Syncing decks...');
        }
      }
    } catch {
      setAuthError('Authentication failed. Please try again.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleManualSync = async () => {
    if (!supabase || !authUser) return;
    setSyncStatus('syncing');
    const { error } = await supabase.from('user_data').upsert({
      user_id: authUser.id,
      decks,
      collection,
      updated_at: new Date().toISOString(),
    });
    setSyncStatus(error ? 'error' : 'synced');
    showToast(error ? 'Cloud sync failed' : 'Synced to cloud!');
  };

  const handleSignOut = async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
    setAuthModalOpen(false);
    showToast('Signed out');
  };

  // Auto-import shared ?deck=... URL once cards are loaded
  useEffect(() => {
    if (Platform.OS !== 'web' || handledUrlDeckRef.current || allCards.length === 0) return;
    handledUrlDeckRef.current = true;
    try {
      const params = new URLSearchParams(window.location.search);
      const encoded = params.get('deck');
      if (!encoded) return;
      const decoded = decodeDeckFromUrl(encoded);
      if (decoded) {
        const newId = createDeck(decoded.name, decoded.cards);
        setSelectedDeckId(newId);
        setTab('decks');
        showToast(`Imported shared deck: ${decoded.name}`);
      } else {
        showToast('Shared deck link was invalid');
      }
      window.history.replaceState({}, '', window.location.pathname);
    } catch {
      // Ignore URL parse errors
    }
  }, [allCards]);

  const activeDeck = useMemo(
    () => decks.find((d) => d.id === selectedDeckId) || null,
    [decks, selectedDeckId]
  );

  const lockedDeckColors = useMemo(() => {
    if (tab !== 'decks' || !activeDeck || !isAddingCards) return [];
    const cols = new Set<string>();
    for (const id of Object.keys(activeDeck.cards)) {
      const c = CARD_MAP.get(id);
      if (c && c.cardType === 'Character' && c.color) {
        cols.add(c.color);
      }
    }
    return cols.size >= 2 ? Array.from(cols) : [];
  }, [tab, activeDeck, isAddingCards, allCards]);

  const sets = useMemo(
    () => ['ALL', ...Array.from(new Set(allCards.map((c) => c.setCode))).sort()],
    [allCards]
  );
  const rarities = useMemo(
    () =>
      [
        'ALL',
        ...Array.from(new Set(allCards.map((c) => c.rarity).filter(Boolean))).sort(
          (a, b) => (RARITY_RANK[b] || 0) - (RARITY_RANK[a] || 0)
        ),
      ],
    [allCards]
  );
  const ranges = useMemo(
    () => ['ALL', ...Array.from(new Set(allCards.map((c) => c.range).filter(Boolean) as string[])).sort()],
    [allCards]
  );

  const colors = ['ALL', 'Red', 'Blue', 'Yellow', 'Green', 'Purple', 'Orange'];
  const levels = ['ALL', '1', '2', '3', '4', '5', '6', '7+'];

  const activeFilterCount = [
    selectedSet !== 'ALL',
    selectedColors.length > 0,
    selectedLevel !== 'ALL',
    selectedType !== 'ALL',
    selectedRarity !== 'ALL',
    selectedRange !== 'ALL',
    sortBy !== 'ID',
  ].filter(Boolean).length;

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    const ALT_RARITIES = new Set(['MR', 'SEC', 'PR']);
    const preferredByBase = new Map<string, string>();
    for (const c of allCards) {
      const existingId = preferredByBase.get(c.baseId);
      if (!existingId) {
        preferredByBase.set(c.baseId, c.id);
      } else {
        const existing = CARD_MAP.get(existingId);
        if (existing && ALT_RARITIES.has(existing.rarity) && !ALT_RARITIES.has(c.rarity)) {
          preferredByBase.set(c.baseId, c.id);
        }
      }
    }

    const list = allCards.filter((c) => {
      if (tab === 'binder' && !(collection[c.id] > 0)) return false;
      if (hideAltArts && tab !== 'binder') {
        if (preferredByBase.get(c.baseId) !== c.id) return false;
      }
      if (selectedSet !== 'ALL' && c.setCode !== selectedSet) return false;
      if (selectedColors.length > 0 && !selectedColors.includes(c.color)) return false;
      if (
        lockedDeckColors.length >= 2 &&
        c.cardType === 'Character' &&
        !lockedDeckColors.includes(c.color)
      ) {
        return false;
      }
      if (selectedType !== 'ALL' && c.cardType !== selectedType) return false;
      if (selectedRarity !== 'ALL' && c.rarity !== selectedRarity) return false;
      if (selectedRange !== 'ALL' && c.range !== selectedRange) return false;
      if (selectedLevel !== 'ALL') {
        if (c.cardType !== 'Character') return false;
        const lv = c.level || 0;
        if (selectedLevel === '7+' ? lv < 7 : lv !== Number(selectedLevel)) return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.baseId.toLowerCase().includes(q) ||
        (c.feature || '').toLowerCase().includes(q) ||
        (c.effectText || '').toLowerCase().includes(q)
      );
    });

    if (sortBy === 'LV_ASC') {
      return [...list].sort((a, b) => (a.level || 0) - (b.level || 0) || a.baseId.localeCompare(b.baseId));
    }
    if (sortBy === 'LV_DESC') {
      return [...list].sort((a, b) => (b.level || 0) - (a.level || 0) || a.baseId.localeCompare(b.baseId));
    }
    if (sortBy === 'PWR_DESC') {
      return [...list].sort((a, b) => (b.power || 0) - (a.power || 0) || a.baseId.localeCompare(b.baseId));
    }
    if (sortBy === 'RARITY') {
      return [...list].sort(
        (a, b) => (RARITY_RANK[b.rarity] || 0) - (RARITY_RANK[a.rarity] || 0) || a.baseId.localeCompare(b.baseId)
      );
    }
    return list;
  }, [
    allCards,
    tab,
    collection,
    query,
    selectedSet,
    selectedColors,
    lockedDeckColors,
    selectedLevel,
    selectedType,
    selectedRarity,
    selectedRange,
    sortBy,
    hideAltArts,
  ]);

  // Arrow-key browsing & Escape to close on Web when Card Detail is open
  useEffect(() => {
    if (Platform.OS !== 'web' || !activeCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActiveCard(null);
        return;
      }
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const list = filteredCards.length > 0 ? filteredCards : allCards;
      const idx = list.findIndex((c) => c.id === activeCard.id || c.baseId === activeCard.baseId);
      if (idx === -1) return;
      e.preventDefault();
      const nextIdx =
        e.key === 'ArrowRight'
          ? (idx + 1) % list.length
          : (idx - 1 + list.length) % list.length;
      setActiveCard(list[nextIdx]);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeCard, filteredCards, allCards]);

  const totalOwnedCopies = useMemo(
    () => Object.values(collection).reduce((s, n) => s + n, 0),
    [collection]
  );

  const activeDeckStats = useMemo(() => {
    if (!activeDeck) {
      return {
        mainEntries: [],
        rushEntries: [],
        missingEntries: [] as { card: Card; missing: number }[],
        mainCount: 0,
        rushCount: 0,
        missingCount: 0,
        lv12Odds: 0,
        lv13Odds: 0,
        levelCurve: { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0, '6': 0, '7+': 0 },
        colorCounts: {} as Record<string, number>,
      };
    }
    const entries = Object.entries(activeDeck.cards)
      .map(([id, qty]) => ({ card: CARD_MAP.get(id)!, qty }))
      .filter((x) => x.card);

    const main = entries
      .filter((e) => e.card.cardType === 'Character')
      .sort(
        (a, b) =>
          (a.card.level || 0) - (b.card.level || 0) ||
          a.card.baseId.localeCompare(b.card.baseId)
      );

    const rush = entries
      .filter((e) => e.card.cardType === 'RushPoint')
      .sort((a, b) => a.card.baseId.localeCompare(b.card.baseId));

    const curve: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0, '6': 0, '7+': 0 };
    const cCounts: Record<string, number> = {};

    main.forEach(({ card, qty }) => {
      const lv = card.level || 1;
      const key = lv >= 7 ? '7+' : String(lv);
      curve[key] = (curve[key] || 0) + qty;
      cCounts[card.color] = (cCounts[card.color] || 0) + qty;
    });

    let missing = 0;
    const missingEntries: { card: Card; missing: number }[] = [];
    for (const { card, qty } of entries) {
      const owned = collection[card.id] || 0;
      if (owned < qty) {
        const diff = qty - owned;
        missing += diff;
        missingEntries.push({ card, missing: diff });
      }
    }

    const mainCount = main.reduce((s, e) => s + e.qty, 0);
    const lv12Count = (curve['1'] || 0) + (curve['2'] || 0);
    const lv13Count = lv12Count + (curve['3'] || 0);

    return {
      mainEntries: main,
      rushEntries: rush,
      missingEntries,
      mainCount,
      rushCount: rush.reduce((s, e) => s + e.qty, 0),
      missingCount: missing,
      lv12Odds: calcAtLeastOneOdds(mainCount, lv12Count, 5),
      lv13Odds: calcAtLeastOneOdds(mainCount, lv13Count, 5),
      levelCurve: curve,
      colorCounts: cCounts,
    };
  }, [activeDeck, collection, allCards]);

  const maxCurveVal = Math.max(1, ...Object.values(activeDeckStats.levelCurve));

  const copyOrShareText = async (text: string, successMsg: string) => {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(text);
        showToast(successMsg);
        return;
      } catch {
        // Fall through to Share
      }
    }
    await Share.share({ message: text });
  };

  const handleAddCard = (deckId: string, card: Card) => {
    const err = addCardToDeck(deckId, card);
    if (err) showToast(err);
  };

  const handleCreateDeckSubmit = () => {
    const id = createDeck(newDeckName);
    setNewDeckName('');
    setNewDeckModalOpen(false);
    setSelectedDeckId(id);
    setTab('decks');
  };

  const handleImportSubmit = () => {
    const lines = importText.split(/\r?\n/);
    const imported: Record<string, number> = {};
    let totalCards = 0;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const qtyFirst = line.match(/^(\d+)\s*x?\s+.*?\b([A-Z]{2,4}\d{2}-\d{3}[A-Z]?)\b/i);
      const idFirst = line.match(/\b([A-Z]{2,4}\d{2}-\d{3}[A-Z]?)\b.*?x?\s*(\d+)$/i);

      let qty = 0;
      let baseId = '';
      if (qtyFirst) {
        qty = parseInt(qtyFirst[1], 10);
        baseId = qtyFirst[2].toUpperCase();
      } else if (idFirst) {
        baseId = idFirst[1].toUpperCase();
        qty = parseInt(idFirst[2], 10);
      }

      if (qty > 0 && baseId) {
        const card = BASE_ID_MAP.get(baseId);
        if (card) {
          const maxCopies = card.cardType === 'RushPoint' ? 9 : 3;
          const clamped = Math.min(maxCopies, (imported[card.id] || 0) + qty);
          totalCards += clamped - (imported[card.id] || 0);
          imported[card.id] = clamped;
        }
      }
    }

    if (totalCards === 0) {
      showToast('No valid card IDs found (e.g. 3x BP01-001)');
      return;
    }

    const id = createDeck(importName || 'Imported Deck', imported);
    setImportText('');
    setImportName('');
    setImportModalOpen(false);
    setSelectedDeckId(id);
    setTab('decks');
    showToast(`Imported ${totalCards} cards!`);
  };

  const handleDownloadBackup = async () => {
    const payload = JSON.stringify(
      { version: 1, exportedAt: new Date().toISOString(), decks, collection },
      null,
      2
    );
    if (Platform.OS === 'web') {
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      link.download = `rushforge-backup-${dateStr}.json`;
      link.href = url;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast('Backup JSON downloaded!');
      return;
    }
    await Share.share({ message: payload });
  };

  const applyBackupJson = (raw: string) => {
    if (!raw || raw.length > MAX_BACKUP_LEN) {
      showToast('Backup file is too large (max 500 KB)');
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || (!Array.isArray(parsed.decks) && typeof parsed.collection !== 'object')) {
        showToast('Invalid backup file format');
        return;
      }

      const safeDecks: Deck[] = [];
      if (Array.isArray(parsed.decks)) {
        for (const d of parsed.decks.slice(0, MAX_DECKS)) {
          if (!d || typeof d !== 'object') continue;
          const safeCards: Record<string, number> = {};
          if (d.cards && typeof d.cards === 'object' && !Array.isArray(d.cards)) {
            for (const [id, qty] of Object.entries(d.cards)) {
              if (UNSAFE_KEYS.has(id)) continue;
              const card = CARD_MAP.get(id);
              if (card && typeof qty === 'number' && Number.isFinite(qty) && qty > 0) {
                const maxCopies = card.cardType === 'RushPoint' ? 9 : 3;
                safeCards[id] = Math.min(maxCopies, Math.floor(qty));
              }
            }
          }
          safeDecks.push({
            id:
              typeof d.id === 'string' && d.id.trim()
                ? d.id.slice(0, 64)
                : `deck-${Date.now()}-${safeDecks.length}`,
            name:
              String(d.name || 'Imported Deck')
                .trim()
                .slice(0, MAX_DECK_NAME_LEN) || 'Imported Deck',
            cards: safeCards,
            coverUrl: isSafeHttpsUrl(d.coverUrl) ? d.coverUrl : undefined,
            notes: typeof d.notes === 'string' ? d.notes.slice(0, MAX_NOTES_LEN) : '',
          });
        }
      }

      const safeCollection: Record<string, number> = {};
      if (
        parsed.collection &&
        typeof parsed.collection === 'object' &&
        !Array.isArray(parsed.collection)
      ) {
        for (const [id, qty] of Object.entries(parsed.collection)) {
          if (UNSAFE_KEYS.has(id)) continue;
          if (CARD_MAP.has(id) && typeof qty === 'number' && Number.isFinite(qty) && qty > 0) {
            safeCollection[id] = Math.min(999, Math.floor(qty));
          }
        }
      }

      restoreBackup(safeDecks, safeCollection);
      setBackupRestoreText('');
      setBackupModalOpen(false);
      showToast(`Restored ${safeDecks.length} decks & binder!`);
    } catch {
      showToast('Could not parse backup JSON');
    }
  };

  const handlePickBackupFileWeb = () => {
    if (Platform.OS !== 'web') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = (e: any) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => applyBackupJson(String(reader.result || ''));
      reader.readAsText(file);
    };
    input.click();
  };

  const startTestHand = () => {
    if (!activeDeck) return;
    const pool: Card[] = [];
    for (const { card, qty } of activeDeckStats.mainEntries) {
      for (let i = 0; i < qty; i++) pool.push(card);
    }
    if (pool.length === 0) {
      showToast('Add character cards to test a hand');
      return;
    }
    const shuffled = shuffleArray(pool);
    setSimHand(shuffled.slice(0, 5));
    setSimLibrary(shuffled.slice(5));
    setTestHandOpen(true);
  };

  const drawOneSim = () => {
    if (simLibrary.length === 0) return;
    setSimHand((h) => [...h, simLibrary[0]]);
    setSimLibrary((lib) => lib.slice(1));
  };

  const handleExportText = async () => {
    if (!activeDeck) return;
    const { mainEntries, rushEntries, mainCount, rushCount } = activeDeckStats;
    const text = [
      `=== ${activeDeck.name} ===`,
      `Main Deck (${mainCount}/50):`,
      ...mainEntries.map((e) => `${e.qty}x ${e.card.name} (${e.card.baseId})`),
      '',
      `Rush Points (${rushCount}/9):`,
      ...rushEntries.map((e) => `${e.qty}x ${e.card.name} (${e.card.baseId})`),
    ].join('\n');
    await copyOrShareText(text, 'Decklist copied to clipboard!');
  };

  const handleCopyMissing = async () => {
    if (!activeDeck || activeDeckStats.missingEntries.length === 0) return;
    const text = [
      `WTB — Missing for ${activeDeck.name} (${activeDeckStats.missingCount} cards):`,
      ...activeDeckStats.missingEntries.map(
        (e) => `${e.missing}x ${e.card.name} (${e.card.baseId} • ${e.card.rarity})`
      ),
    ].join('\n');
    await copyOrShareText(text, 'Missing cards WTB list copied!');
  };

  const handleShareDeckLink = async () => {
    if (!activeDeck) return;
    if (Object.keys(activeDeck.cards).length === 0) {
      showToast('Add cards before sharing a link');
      return;
    }
    const encoded = encodeDeckForUrl(activeDeck);
    const baseUrl =
      Platform.OS === 'web'
        ? `${window.location.origin}${window.location.pathname}`
        : 'https://rushforge.pages.dev/';
    const shareUrl = `${baseUrl}?deck=${encoded}`;
    await copyOrShareText(shareUrl, 'Shareable deck link copied!');
  };

  const handleExportImage = async () => {
    if (!activeDeck) return;

    if (Platform.OS === 'web') {
      try {
        showToast('Generating deck PNG...');
        await exportDeckToPngWeb(
          activeDeck.name,
          activeDeckStats.mainEntries,
          activeDeckStats.rushEntries,
          activeDeckStats.mainCount,
          activeDeckStats.rushCount,
          activeDeckStats.levelCurve,
          activeDeckStats.colorCounts
        );
        showToast('Deck image downloaded!');
      } catch {
        showToast('Image export failed');
      }
      return;
    }

    try {
      const uri = await deckShotRef.current?.capture?.();
      if (!uri) {
        showToast('Could not capture deck image');
        return;
      }
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: activeDeck?.name });
      } else {
        showToast('Sharing is not available on this device');
      }
    } catch {
      showToast('Image export failed');
    }
  };

  const handleTraitFilter = (trait: string) => {
    const clean = trait.trim();
    if (!clean) return;
    setActiveCard(null);
    setQuery(clean);
    if (tab === 'decks' && !isAddingCards) {
      setTab('cards');
    }
    showToast(`Filtered by trait: ${clean}`);
  };

  const resetFilters = () => {
    setSelectedSet('ALL');
    setSelectedColors([]);
    setSelectedLevel('ALL');
    setSelectedType('ALL');
    setSelectedRarity('ALL');
    setSelectedRange('ALL');
    setSortBy('ID');
  };

  const renderFilterBar = () => (
    <View style={styles.controls}>
      <View style={styles.searchRow}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search name, ID, trait..."
          placeholderTextColor="#64748b"
          style={[styles.searchInput, { flex: 1 }]}
        />
        {tab !== 'binder' && (
          <Pressable
            onPress={() => setHideAltArts((v) => !v)}
            style={[styles.altToggle, hideAltArts && styles.altToggleActive]}
          >
            <Text style={styles.altToggleText}>{hideAltArts ? 'Base Only' : 'All Arts'}</Text>
          </Pressable>
        )}
        <Pressable
          onPress={() => setFiltersExpanded((v) => !v)}
          style={[styles.altToggle, (filtersExpanded || activeFilterCount > 0) && styles.altToggleActive]}
        >
          <Text style={styles.altToggleText}>
            Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </Text>
        </Pressable>
      </View>

      {filtersExpanded && (
        <View style={{ gap: 7, marginTop: 2 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillRow}>
            {sets.map((s) => (
              <Pressable
                key={s}
                onPress={() => setSelectedSet(s)}
                style={[styles.pill, selectedSet === s && styles.pillActive]}
              >
                <Text style={styles.pillText}>{s}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillRow}>
            {colors.map((c) => {
              const isActive =
                c === 'ALL' ? selectedColors.length === 0 : selectedColors.includes(c);
              return (
                <Pressable
                  key={c}
                  onPress={() => toggleColor(c)}
                  style={[
                    styles.pill,
                    isActive && {
                      backgroundColor: COLOR_HEX[c] || '#2563eb',
                      borderColor: COLOR_HEX[c] || '#2563eb',
                    },
                  ]}
                >
                  <Text style={styles.pillText}>{c}</Text>
                </Pressable>
              );
            })}
            <View style={styles.pillDivider} />
            {(['ALL', 'Character', 'RushPoint'] as const).map((t) => (
              <Pressable
                key={t}
                onPress={() => setSelectedType(t)}
                style={[styles.pill, selectedType === t && styles.pillActive]}
              >
                <Text style={styles.pillText}>{t === 'ALL' ? 'All Types' : t}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillRow}>
            {levels.map((lv) => (
              <Pressable
                key={lv}
                onPress={() => setSelectedLevel(lv)}
                style={[styles.pill, selectedLevel === lv && styles.pillActive]}
              >
                <Text style={styles.pillText}>{lv === 'ALL' ? 'All Lv' : `Lv ${lv}`}</Text>
              </Pressable>
            ))}
            <View style={styles.pillDivider} />
            {rarities.map((r) => (
              <Pressable
                key={r}
                onPress={() => setSelectedRarity(r)}
                style={[styles.pill, selectedRarity === r && styles.pillActive]}
              >
                <Text style={styles.pillText}>{r === 'ALL' ? 'All Rarity' : r}</Text>
              </Pressable>
            ))}
            <View style={styles.pillDivider} />
            {ranges.map((rg) => (
              <Pressable
                key={rg}
                onPress={() => setSelectedRange(rg)}
                style={[styles.pill, selectedRange === rg && styles.pillActive]}
              >
                <Text style={styles.pillText}>{rg === 'ALL' ? 'All Range' : rg}</Text>
              </Pressable>
            ))}
          </ScrollView>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillRow}>
            {(
              [
                ['ID', 'Sort: ID'],
                ['LV_ASC', 'Lv ↑'],
                ['LV_DESC', 'Lv ↓'],
                ['PWR_DESC', 'Power ↓'],
                ['RARITY', 'Rarity'],
              ] as [SortKey, string][]
            ).map(([key, label]) => (
              <Pressable
                key={key}
                onPress={() => setSortBy(key)}
                style={[styles.pill, sortBy === key && styles.pillActive]}
              >
                <Text style={styles.pillText}>{label}</Text>
              </Pressable>
            ))}
            {activeFilterCount > 0 && (
              <Pressable onPress={resetFilters} style={[styles.pill, { backgroundColor: '#7f1d1d', borderColor: '#7f1d1d' }]}>
                <Text style={styles.pillText}>Reset</Text>
              </Pressable>
            )}
          </ScrollView>
        </View>
      )}
    </View>
  );

  const renderDeckGridCard = (deckId: string, card: Card, qty: number) => {
    const owned = collection[card.id] || 0;
    const missing = Math.max(0, qty - owned);
    return (
      <View key={card.id} style={[styles.deckGridTile, { width: deckCardWidth }]}>
        <Pressable onPress={() => setActiveCard(card)}>
          <Image
            source={getImageSource(card.imageUrl)}
            style={[styles.cardImg, { height: deckCardHeight }]}
            contentFit="cover"
            cachePolicy="memory-disk"
          />
          <View style={styles.qtyBadge}>
            <Text style={styles.qtyBadgeText}>×{qty}</Text>
          </View>
          {missing > 0 && (
            <View style={styles.missingBadge}>
              <Text style={styles.missingBadgeText}>Need {missing}</Text>
            </View>
          )}
        </Pressable>
        <View style={styles.tileControls}>
          <Pressable style={styles.tileBtn} onPress={() => removeCardFromDeck(deckId, card.id)}>
            <Text style={styles.tileBtnText}>−</Text>
          </Pressable>
          <Text style={styles.tileQtyText}>{qty}</Text>
          <Pressable style={styles.tileBtn} onPress={() => handleAddCard(deckId, card)}>
            <Text style={styles.tileBtnText}>+</Text>
          </Pressable>
        </View>
      </View>
    );
  };

  const renderDeckListRow = (deckId: string, card: Card, qty: number) => {
    const owned = collection[card.id] || 0;
    const missing = Math.max(0, qty - owned);
    return (
      <View key={card.id} style={styles.compactRow}>
        <Pressable style={styles.compactRowLeft} onPress={() => setActiveCard(card)}>
          <Image
            source={getImageSource(card.imageUrl)}
            style={styles.compactThumb}
            contentFit="cover"
            cachePolicy="memory-disk"
          />
          <View style={{ flex: 1 }}>
            <Text style={styles.compactName} numberOfLines={1}>
              {card.name}
            </Text>
            <Text style={styles.compactSub}>
              {card.baseId} • {card.rarity}
              {card.cardType === 'Character' ? ` • Lv ${card.level}` : ''}
              {missing > 0 ? ` • Need ${missing}` : ''}
            </Text>
          </View>
        </Pressable>
        <View style={styles.stepper}>
          <Pressable style={styles.tileBtn} onPress={() => removeCardFromDeck(deckId, card.id)}>
            <Text style={styles.tileBtnText}>−</Text>
          </Pressable>
          <Text style={styles.stepQty}>{qty}</Text>
          <Pressable style={styles.tileBtn} onPress={() => handleAddCard(deckId, card)}>
            <Text style={styles.tileBtnText}>+</Text>
          </Pressable>
        </View>
      </View>
    );
  };

  const activeLegality = getLegalityStatus(activeDeckStats.mainCount, activeDeckStats.rushCount);
  const activeCardPrintings = activeCard ? PRINTINGS_BY_BASE.get(activeCard.baseId) || [] : [];
  const activeCardTraits = activeCard?.feature
    ? activeCard.feature
        .split(/[/,•|]/)
        .map((t) => t.trim())
        .filter(Boolean)
    : [];

  if (loadingCards && allCards.length === 0) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <ActivityIndicator size="large" color="#3b82f6" />
        <Text style={[styles.subtitle, { marginTop: 12 }]}>Loading card catalog...</Text>
      </SafeAreaView>
    );
  }

  if (loadError && allCards.length === 0) {
    return (
      <SafeAreaView style={[styles.container, { justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
        <Text style={styles.emptyTitle}>Failed to Load Cards</Text>
        <Text style={[styles.emptySub, { marginBottom: 16 }]}>{loadError}</Text>
        <Pressable style={styles.primaryBtn} onPress={loadCardData}>
          <Text style={styles.primaryBtnText}>Retry</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />

      <View style={styles.appShell}>
        {/* Top Navigation Bar */}
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>RushForge</Text>
            <Text style={styles.subtitle}>
              {tab === 'cards'
                ? `${filteredCards.length} Cards`
                : tab === 'binder'
                ? `${totalOwnedCopies} Owned Copies`
                : `${decks.length} Saved Decks`}
            </Text>
          </View>
          <View style={styles.tabs}>
            <Pressable
              onPress={() => {
                setTab('cards');
                setIsAddingCards(false);
              }}
              style={[styles.tabBtn, tab === 'cards' && styles.tabBtnActive]}
            >
              <Text style={styles.tabText}>Cards</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setTab('decks');
                setIsAddingCards(false);
              }}
              style={[styles.tabBtn, tab === 'decks' && styles.tabBtnActive]}
            >
              <Text style={styles.tabText}>Decks</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setTab('binder');
                setIsAddingCards(false);
              }}
              style={[styles.tabBtn, tab === 'binder' && styles.tabBtnActive]}
            >
              <Text style={styles.tabText}>Binder</Text>
            </Pressable>
            {supabase && (
              <Pressable
                onPress={() => {
                  setAuthError(null);
                  setAuthModalOpen(true);
                }}
                style={[styles.tabBtn, authUser ? styles.accountBtnSignedIn : styles.accountBtn]}
              >
                <Text style={styles.tabText}>
                  {authUser
                    ? syncStatus === 'syncing'
                      ? 'Sync...'
                      : '☁ Account'
                    : 'Sign In'}
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        {toast && (
          <View style={styles.toast}>
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        )}

        {supabase &&
          !authUser &&
          !syncNudgeDismissed &&
          (tab === 'decks' || tab === 'binder') &&
          (decks.length > 0 || totalOwnedCopies > 0) && (
            <View style={styles.syncNudgeBanner}>
              <Text style={styles.syncNudgeText}>
                Saved only on this browser. Sign in to sync across devices.
              </Text>
              <View style={styles.syncNudgeActions}>
                <Pressable
                  style={styles.syncNudgeBtn}
                  onPress={() => {
                    setAuthMode('signup');
                    setAuthError(null);
                    setAuthModalOpen(true);
                  }}
                >
                  <Text style={styles.syncNudgeBtnText}>Sign In</Text>
                </Pressable>
                <Pressable
                  onPress={() => setSyncNudgeDismissed(true)}
                  style={styles.syncNudgeClose}
                >
                  <Text style={styles.syncNudgeCloseText}>✕</Text>
                </Pressable>
              </View>
            </View>
          )}

        {/* ================= TAB 1 & 3: CARD VIEWER / BINDER ================= */}
        {(tab === 'cards' || tab === 'binder') && (
          <>
            {renderFilterBar()}
            <FlatList
              key={`cards-grid-${numColumns}`}
              data={filteredCards}
              keyExtractor={(item) => item.id}
              numColumns={numColumns}
              contentContainerStyle={styles.grid}
              columnWrapperStyle={styles.gridRow}
              initialNumToRender={15}
              maxToRenderPerBatch={15}
              windowSize={7}
              ListEmptyComponent={
                tab === 'binder' ? (
                  <View style={styles.emptyBox}>
                    <Text style={styles.emptyTitle}>Your Binder is empty</Text>
                    <Text style={styles.emptySub}>
                      Open any card in the Cards tab and tap + under "Owned in Binder" to track your collection.
                    </Text>
                  </View>
                ) : null
              }
              renderItem={({ item }) => {
                const owned = collection[item.id] || 0;
                return (
                  <Pressable
                    style={[styles.cardTile, { width: cardWidth }]}
                    onPress={() => setActiveCard(item)}
                  >
                    <View>
                      <Image
                        source={getImageSource(item.imageUrl)}
                        style={[styles.cardImg, { height: cardHeight }]}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                      />
                      {owned > 0 && (
                        <View style={styles.ownedBadge}>
                          <Text style={styles.ownedBadgeText}>★{owned}</Text>
                        </View>
                      )}
                    </View>
                    <View style={styles.cardMeta}>
                      <Text numberOfLines={1} style={styles.cardName}>
                        {item.name}
                      </Text>
                      <Text style={styles.cardSub}>
                        {item.baseId} • {item.rarity}
                      </Text>
                    </View>
                  </Pressable>
                );
              }}
            />
          </>
        )}

        {/* ================= TAB 2: DECK MANAGER ================= */}
        {tab === 'decks' && !activeDeck && (
          <View style={{ flex: 1 }}>
            <View style={styles.deckListHeader}>
              <Text style={styles.sectionHeaderNoMargin}>My Decks</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Pressable style={styles.secondaryBtn} onPress={() => setBackupModalOpen(true)}>
                  <Text style={styles.primaryBtnText}>Backup</Text>
                </Pressable>
                <Pressable style={styles.secondaryBtn} onPress={() => setImportModalOpen(true)}>
                  <Text style={styles.primaryBtnText}>Import</Text>
                </Pressable>
                <Pressable style={styles.primaryBtn} onPress={() => setNewDeckModalOpen(true)}>
                  <Text style={styles.primaryBtnText}>+ New</Text>
                </Pressable>
              </View>
            </View>

            <FlatList
              data={decks}
              keyExtractor={(d) => d.id}
              contentContainerStyle={{ padding: 12, gap: 10 }}
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyTitle}>No decks yet</Text>
                  <Text style={styles.emptySub}>
                    Create a deck, import a text list, or tap any card in the Cards tab and choose "Add to Deck".
                  </Text>
                  <Pressable
                    style={[styles.primaryBtn, { marginTop: 14 }]}
                    onPress={() => setNewDeckModalOpen(true)}
                  >
                    <Text style={styles.primaryBtnText}>+ Create Your First Deck</Text>
                  </Pressable>
                </View>
              }
              renderItem={({ item }) => {
                const { main, rush, coverUrl } = getDeckCounts(item);
                const legality = getLegalityStatus(main, rush);
                return (
                  <Pressable
                    style={styles.deckCardRow}
                    onPress={() => {
                      setSelectedDeckId(item.id);
                      setIsAddingCards(false);
                    }}
                  >
                    {coverUrl ? (
                      <Image
                        source={getImageSource(coverUrl)}
                        style={styles.deckCoverThumb}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                      />
                    ) : (
                      <View style={[styles.deckCoverThumb, styles.deckCoverEmpty]}>
                        <Text style={styles.deckCoverEmptyText}>MHR</Text>
                      </View>
                    )}
                    <View style={{ flex: 1 }}>
                      <Text style={styles.deckCardTitle} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <View style={[styles.legalityBadge, { backgroundColor: legality.bg }]}>
                        <Text style={[styles.legalityText, { color: legality.color }]}>
                          {legality.label}
                        </Text>
                      </View>
                    </View>
                    <Pressable style={styles.deleteDeckBtn} onPress={() => deleteDeck(item.id)}>
                      <Text style={styles.clearBtnText}>Delete</Text>
                    </Pressable>
                  </Pressable>
                );
              }}
            />
          </View>
        )}

        {/* ================= TAB 2B: DECK EDITOR ================= */}
        {tab === 'decks' && activeDeck && !isAddingCards && (
          <View style={{ flex: 1 }}>
            <View style={styles.subHeader}>
              <Pressable onPress={() => setSelectedDeckId(null)} style={styles.backBtn}>
                <Text style={styles.backBtnText}>← Decks</Text>
              </Pressable>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Pressable
                  style={styles.secondaryBtn}
                  onPress={() => setDeckViewMode((m) => (m === 'grid' ? 'list' : 'grid'))}
                >
                  <Text style={styles.primaryBtnText}>
                    {deckViewMode === 'grid' ? 'List View' : 'Grid View'}
                  </Text>
                </Pressable>
                <Pressable style={styles.secondaryBtn} onPress={startTestHand}>
                  <Text style={styles.primaryBtnText}>Test Hand</Text>
                </Pressable>
                <Pressable style={styles.primaryBtn} onPress={() => setIsAddingCards(true)}>
                  <Text style={styles.primaryBtnText}>+ Add</Text>
                </Pressable>
              </View>
            </View>

            <ScrollView contentContainerStyle={styles.deckScroll}>
              <View style={styles.deckHeaderCard}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <TextInput
                    value={activeDeck.name}
                    onChangeText={(txt) => renameDeck(activeDeck.id, txt)}
                    style={[styles.deckNameInput, { flex: 1 }]}
                    placeholder="Deck Name"
                    placeholderTextColor="#64748b"
                  />
                  <View style={[styles.legalityBadge, { backgroundColor: activeLegality.bg }]}>
                    <Text style={[styles.legalityText, { color: activeLegality.color }]}>
                      {activeLegality.label}
                    </Text>
                  </View>
                </View>

                {activeDeckStats.missingCount > 0 && (
                  <View style={styles.missingBar}>
                    <Text style={styles.missingSummary}>
                      Binder check: missing {activeDeckStats.missingCount} card(s)
                    </Text>
                    <Pressable style={styles.copyMissingBtn} onPress={handleCopyMissing}>
                      <Text style={styles.copyMissingText}>Copy Missing</Text>
                    </Pressable>
                  </View>
                )}

                <View style={styles.deckActionRow}>
                  <Pressable style={styles.exportBtn} onPress={handleExportImage}>
                    <Text style={styles.exportBtnText}>Save PNG</Text>
                  </Pressable>
                  <Pressable style={styles.secondaryActionBtn} onPress={handleShareDeckLink}>
                    <Text style={styles.exportBtnText}>Link</Text>
                  </Pressable>
                  <Pressable style={styles.secondaryActionBtn} onPress={handleExportText}>
                    <Text style={styles.exportBtnText}>Text</Text>
                  </Pressable>
                  <Pressable
                    style={styles.secondaryActionBtn}
                    onPress={() => {
                      const copyId = duplicateDeck(activeDeck.id);
                      if (copyId) {
                        setSelectedDeckId(copyId);
                        showToast('Deck duplicated!');
                      }
                    }}
                  >
                    <Text style={styles.exportBtnText}>Copy</Text>
                  </Pressable>
                  <Pressable style={styles.clearBtn} onPress={() => clearDeck(activeDeck.id)}>
                    <Text style={styles.clearBtnText}>Clear</Text>
                  </Pressable>
                </View>

                <TextInput
                  value={activeDeck.notes || ''}
                  onChangeText={(txt) => setDeckNotes(activeDeck.id, txt)}
                  placeholder="Deck notes, combos, tech choices..."
                  placeholderTextColor="#64748b"
                  multiline
                  style={styles.notesInput}
                />
              </View>

              {/* Capturable Visual Deck Area */}
              <ViewShot ref={deckShotRef} options={{ format: 'png', quality: 0.95 }}>
                <View collapsable={false} style={{ backgroundColor: '#090d16', paddingBottom: 12 }}>
                  {/* Level Curve, Color Breakdown & Opening Hand Odds */}
                  <View style={styles.statsCard}>
                    <View style={styles.statsHeader}>
                      <Text style={styles.sectionTitle}>{activeDeck.name} — Level Curve</Text>
                      <View style={styles.colorRow}>
                        {Object.entries(activeDeckStats.colorCounts).map(([color, count]) => (
                          <View
                            key={color}
                            style={[styles.colorChip, { backgroundColor: COLOR_HEX[color] || '#475569' }]}
                          >
                            <Text style={styles.colorChipText}>
                              {color[0]} {count}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>
                    <View style={styles.curveChart}>
                      {Object.entries(activeDeckStats.levelCurve).map(([lv, count]) => {
                        const heightPct = Math.round((count / maxCurveVal) * 100);
                        return (
                          <View key={lv} style={styles.curveCol}>
                            <Text style={styles.curveCount}>{count > 0 ? count : ''}</Text>
                            <View style={styles.curveBarTrack}>
                              <View style={[styles.curveBarFill, { height: `${heightPct}%` }]} />
                            </View>
                            <Text style={styles.curveLabel}>Lv{lv}</Text>
                          </View>
                        );
                      })}
                    </View>
                    {activeDeckStats.mainCount > 0 && (
                      <View style={styles.oddsRow}>
                        <Text style={styles.oddsText}>
                          Opening 5 odds: <Text style={styles.oddsValue}>{activeDeckStats.lv12Odds}%</Text> Lv 1–2  •  {' '}
                          <Text style={styles.oddsValue}>{activeDeckStats.lv13Odds}%</Text> Lv 1–3
                        </Text>
                      </View>
                    )}
                  </View>

                  {/* Main Deck */}
                  <Text style={styles.sectionHeader}>
                    Main Deck ({activeDeckStats.mainCount}/50)
                  </Text>
                  {activeDeckStats.mainEntries.length === 0 ? (
                    <Text style={styles.emptyText}>Tap "+ Add" above to build your deck.</Text>
                  ) : deckViewMode === 'grid' ? (
                    <View style={styles.visualDeckGrid}>
                      {activeDeckStats.mainEntries.map(({ card, qty }) =>
                        renderDeckGridCard(activeDeck.id, card, qty)
                      )}
                    </View>
                  ) : (
                    <View style={{ gap: 6 }}>
                      {activeDeckStats.mainEntries.map(({ card, qty }) =>
                        renderDeckListRow(activeDeck.id, card, qty)
                      )}
                    </View>
                  )}

                  {/* Rush Points */}
                  <Text style={[styles.sectionHeader, { marginTop: 18 }]}>
                    Rush Points ({activeDeckStats.rushCount}/9)
                  </Text>
                  {activeDeckStats.rushEntries.length === 0 ? (
                    <Text style={styles.emptyText}>No Rush Point cards added yet.</Text>
                  ) : deckViewMode === 'grid' ? (
                    <View style={styles.visualDeckGrid}>
                      {activeDeckStats.rushEntries.map(({ card, qty }) =>
                        renderDeckGridCard(activeDeck.id, card, qty)
                      )}
                    </View>
                  ) : (
                    <View style={{ gap: 6 }}>
                      {activeDeckStats.rushEntries.map(({ card, qty }) =>
                        renderDeckListRow(activeDeck.id, card, qty)
                      )}
                    </View>
                  )}
                </View>
              </ViewShot>
            </ScrollView>
          </View>
        )}

        {/* ================= TAB 2C: ADD CARDS PICKER ================= */}
        {tab === 'decks' && activeDeck && isAddingCards && (
          <View style={{ flex: 1 }}>
            <View style={styles.subHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.pickerTitle} numberOfLines={1}>
                  Adding to: {activeDeck.name}
                </Text>
                <Text style={styles.subtitle}>
                  Main {activeDeckStats.mainCount}/50 • Rush {activeDeckStats.rushCount}/9
                  {lockedDeckColors.length >= 2 ? ` • Locked: ${lockedDeckColors.join(' / ')}` : ''}
                </Text>
              </View>
              <Pressable style={styles.primaryBtn} onPress={() => setIsAddingCards(false)}>
                <Text style={styles.primaryBtnText}>Done</Text>
              </Pressable>
            </View>

            {renderFilterBar()}

            <FlatList
              key={`picker-grid-${numColumns}`}
              data={filteredCards}
              keyExtractor={(item) => item.id}
              numColumns={numColumns}
              contentContainerStyle={styles.grid}
              columnWrapperStyle={styles.gridRow}
              initialNumToRender={15}
              maxToRenderPerBatch={15}
              windowSize={7}
              renderItem={({ item }) => {
                const qty = activeDeck.cards[item.id] || 0;
                return (
                  <View style={[styles.cardTile, { width: cardWidth }]}>
                    <Pressable onPress={() => setActiveCard(item)}>
                      <Image
                        source={getImageSource(item.imageUrl)}
                        style={[styles.cardImg, { height: cardHeight }]}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                      />
                      {qty > 0 && (
                        <View style={styles.qtyBadge}>
                          <Text style={styles.qtyBadgeText}>×{qty}</Text>
                        </View>
                      )}
                    </Pressable>
                    <View style={styles.tileControls}>
                      <Pressable
                        style={[styles.tileBtn, qty === 0 && styles.tileBtnDisabled]}
                        onPress={() => removeCardFromDeck(activeDeck.id, item.id)}
                        disabled={qty === 0}
                      >
                        <Text style={styles.tileBtnText}>−</Text>
                      </Pressable>
                      <Text style={styles.tileQtyText} numberOfLines={1}>
                        {item.baseId}
                      </Text>
                      <Pressable
                        style={styles.tileBtn}
                        onPress={() => handleAddCard(activeDeck.id, item)}
                      >
                        <Text style={styles.tileBtnText}>+</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              }}
            />
          </View>
        )}

        {/* Footer Bar (About, Privacy, Disclaimer) */}
        <View style={styles.footerBar}>
          <Text style={styles.footerCopy}>Unofficial fan tool • Not affiliated with Marvel</Text>
          <View style={styles.footerLinks}>
            <Pressable onPress={() => setInfoModalTab('about')}>
              <Text style={styles.footerLinkText}>About</Text>
            </Pressable>
            <Text style={styles.footerDot}>•</Text>
            <Pressable onPress={() => setInfoModalTab('privacy')}>
              <Text style={styles.footerLinkText}>Privacy Policy</Text>
            </Pressable>
          </View>
        </View>
      </View>

      {/* ================= MODAL: ABOUT & PRIVACY POLICY ================= */}
      <Modal
        visible={!!infoModalTab}
        transparent
        animationType="fade"
        onRequestClose={() => setInfoModalTab(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setInfoModalTab(null)}
          />
          <View style={styles.modalCard}>
            <View style={styles.authSwitchRow}>
              <Pressable
                style={[styles.authSwitchBtn, infoModalTab === 'about' && styles.authSwitchActive]}
                onPress={() => setInfoModalTab('about')}
              >
                <Text style={styles.actionText}>About & Disclaimer</Text>
              </Pressable>
              <Pressable
                style={[styles.authSwitchBtn, infoModalTab === 'privacy' && styles.authSwitchActive]}
                onPress={() => setInfoModalTab('privacy')}
              >
                <Text style={styles.actionText}>Privacy Policy</Text>
              </Pressable>
            </View>

            <ScrollView style={{ marginTop: 12, maxHeight: 380 }} showsVerticalScrollIndicator={false}>
              {infoModalTab === 'about' ? (
                <View style={{ gap: 10 }}>
                  <Text style={styles.modalTitle}>About RushForge</Text>
                  <Text style={styles.infoBody}>
                    RushForge is a free, fan-made deck builder, card database, and binder tracker built for Marvel Hero Rush TCG players.
                  </Text>
                  <Text style={styles.infoHeading}>Fan-Site Disclaimer</Text>
                  <Text style={styles.infoBody}>
                    RushForge is an unofficial fan project and is not affiliated with, endorsed by, or sponsored by Marvel or the official publishers of Marvel Hero Rush. All card images, character names, and trademarks are the property of their respective owners and are used for informational and deck-building purposes.
                  </Text>
                  <Text style={styles.infoHeading}>Contact</Text>
                  <Text style={styles.infoBody}>
                    For feedback, bug reports, or account inquiries, reach out at: support@rushforge.app
                  </Text>
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  <Text style={styles.modalTitle}>Privacy Policy</Text>
                  <Text style={styles.modalMeta}>Last updated: December 2026</Text>
                  <Text style={styles.infoHeading}>1. Information We Collect</Text>
                  <Text style={styles.infoBody}>
                    Guest mode stores your decks and binder locally in your browser. If you create an optional account, we store your email address and synced deck/binder data securely using Supabase.
                  </Text>
                  <Text style={styles.infoHeading}>2. Advertising & Cookies</Text>
                  <Text style={styles.infoBody}>
                    We may display ads through Google AdSense. Third-party vendors, including Google, use cookies to serve ads based on a user's prior visits to this site or other websites. You may opt out of personalized advertising by visiting Google Ads Settings (adssettings.google.com).
                  </Text>
                  <Text style={styles.infoHeading}>3. Data Deletion</Text>
                  <Text style={styles.infoBody}>
                    You can clear your local data at any time via your browser settings. To request deletion of your cloud account and saved data, contact us at support@rushforge.app.
                  </Text>
                </View>
              )}
            </ScrollView>

            <View style={styles.modalActions}>
              <Pressable style={styles.closeBtn} onPress={() => setInfoModalTab(null)}>
                <Text style={styles.actionText}>Close</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ================= MODAL: ACCOUNT & CLOUD SYNC ================= */}
      <Modal
        visible={authModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAuthModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setAuthModalOpen(false)}
          />
          <View style={styles.modalCard}>
            {authUser ? (
              <>
                <Text style={styles.modalTitle}>RushForge Account</Text>
                <Text style={styles.modalMeta}>{authUser.email}</Text>

                <View style={styles.syncStatusBox}>
                  <Text style={styles.syncStatusText}>
                    Cloud Sync:{' '}
                    {syncStatus === 'syncing'
                      ? 'Syncing...'
                      : syncStatus === 'synced'
                      ? '✓ Up to date'
                      : syncStatus === 'error'
                      ? '⚠ Sync error (tap Sync Now)'
                      : 'Ready'}
                  </Text>
                  <Text style={styles.modalMeta}>
                    {decks.length} deck(s) • {totalOwnedCopies} binder card(s)
                  </Text>
                </View>

                <View style={styles.modalActions}>
                  <Pressable style={styles.addBtn} onPress={handleManualSync}>
                    <Text style={styles.actionText}>Sync Now</Text>
                  </Pressable>
                  <Pressable style={styles.clearBtn} onPress={handleSignOut}>
                    <Text style={styles.clearBtnText}>Sign Out</Text>
                  </Pressable>
                  <Pressable style={styles.closeBtn} onPress={() => setAuthModalOpen(false)}>
                    <Text style={styles.actionText}>Close</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <Text style={styles.modalTitle}>
                  {authMode === 'signin' ? 'Sign In to RushForge' : 'Create Account'}
                </Text>
                <Text style={styles.modalMeta}>
                  Sync your decks and binder automatically across all your devices.
                </Text>

                <View style={styles.authSwitchRow}>
                  <Pressable
                    style={[styles.authSwitchBtn, authMode === 'signin' && styles.authSwitchActive]}
                    onPress={() => {
                      setAuthMode('signin');
                      setAuthError(null);
                    }}
                  >
                    <Text style={styles.actionText}>Log In</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.authSwitchBtn, authMode === 'signup' && styles.authSwitchActive]}
                    onPress={() => {
                      setAuthMode('signup');
                      setAuthError(null);
                    }}
                  >
                    <Text style={styles.actionText}>Sign Up</Text>
                  </Pressable>
                </View>

                <TextInput
                  value={authEmail}
                  onChangeText={setAuthEmail}
                  placeholder="Email address"
                  placeholderTextColor="#64748b"
                  autoCapitalize="none"
                  keyboardType="email-address"
                  style={[styles.searchInput, { marginTop: 12 }]}
                />
                <TextInput
                  value={authPassword}
                  onChangeText={setAuthPassword}
                  placeholder="Password (min 6 characters)"
                  placeholderTextColor="#64748b"
                  secureTextEntry
                  style={[styles.searchInput, { marginTop: 8 }]}
                />

                {authError && <Text style={styles.authErrorText}>{authError}</Text>}

                <View style={styles.modalActions}>
                  <Pressable style={styles.closeBtn} onPress={() => setAuthModalOpen(false)}>
                    <Text style={styles.actionText}>Cancel</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.addBtn, authLoading && styles.tileBtnDisabled]}
                    disabled={authLoading}
                    onPress={handleAuthSubmit}
                  >
                    <Text style={styles.actionText}>
                      {authLoading
                        ? 'Please wait...'
                        : authMode === 'signin'
                        ? 'Log In'
                        : 'Create Account'}
                    </Text>
                  </Pressable>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>

      {/* ================= MODAL: BACKUP & RESTORE ================= */}
      <Modal
        visible={backupModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setBackupModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setBackupModalOpen(false)}
          />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Backup & Restore</Text>
            <Text style={styles.modalMeta}>
              Save all {decks.length} deck(s) and {totalOwnedCopies} binder cards to a file so clearing browser cache never wipes your data.
            </Text>

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
              <Pressable style={styles.addBtn} onPress={handleDownloadBackup}>
                <Text style={styles.actionText}>Download Backup (.json)</Text>
              </Pressable>
              {Platform.OS === 'web' && (
                <Pressable style={styles.removeBtn} onPress={handlePickBackupFileWeb}>
                  <Text style={styles.actionText}>Load File</Text>
                </Pressable>
              )}
            </View>

            <Text style={[styles.modalMeta, { marginTop: 14 }]}>
              Or paste backup JSON below to restore:
            </Text>
            <TextInput
              value={backupRestoreText}
              onChangeText={setBackupRestoreText}
              placeholder='{"version":1,"decks":[...],"collection":{...}}'
              placeholderTextColor="#64748b"
              multiline
              style={[styles.searchInput, { marginTop: 6, height: 100, textAlignVertical: 'top' }]}
            />
            <View style={styles.modalActions}>
              <Pressable style={styles.closeBtn} onPress={() => setBackupModalOpen(false)}>
                <Text style={styles.actionText}>Close</Text>
              </Pressable>
              <Pressable
                style={[styles.addBtn, !backupRestoreText.trim() && styles.tileBtnDisabled]}
                disabled={!backupRestoreText.trim()}
                onPress={() => applyBackupJson(backupRestoreText)}
              >
                <Text style={styles.actionText}>Restore Pasted JSON</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ================= MODAL: CREATE NEW DECK ================= */}
      <Modal
        visible={newDeckModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setNewDeckModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              setNewDeckName('');
              setNewDeckModalOpen(false);
            }}
          />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Create New Deck</Text>
            <TextInput
              value={newDeckName}
              onChangeText={setNewDeckName}
              placeholder="e.g. Red Avengers Aggro"
              placeholderTextColor="#64748b"
              style={[styles.searchInput, { marginTop: 12 }]}
              autoFocus
            />
            <View style={styles.modalActions}>
              <Pressable
                style={styles.closeBtn}
                onPress={() => {
                  setNewDeckName('');
                  setNewDeckModalOpen(false);
                }}
              >
                <Text style={styles.actionText}>Cancel</Text>
              </Pressable>
              <Pressable style={styles.addBtn} onPress={handleCreateDeckSubmit}>
                <Text style={styles.actionText}>Create Deck</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ================= MODAL: IMPORT DECKLIST ================= */}
      <Modal
        visible={importModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setImportModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setImportModalOpen(false)}
          />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Import Decklist</Text>
            <Text style={styles.modalMeta}>
              Paste exported lists or lines like "3x BP01-001"
            </Text>
            <TextInput
              value={importName}
              onChangeText={setImportName}
              placeholder="Deck Name (optional)"
              placeholderTextColor="#64748b"
              style={[styles.searchInput, { marginTop: 10 }]}
            />
            <TextInput
              value={importText}
              onChangeText={setImportText}
              placeholder={'3x "Antimatter" Iron Man (BP01-001)\n3x BP01-002'}
              placeholderTextColor="#64748b"
              multiline
              style={[styles.searchInput, { marginTop: 8, height: 140, textAlignVertical: 'top' }]}
            />
            <View style={styles.modalActions}>
              <Pressable style={styles.closeBtn} onPress={() => setImportModalOpen(false)}>
                <Text style={styles.actionText}>Cancel</Text>
              </Pressable>
              <Pressable style={styles.addBtn} onPress={handleImportSubmit}>
                <Text style={styles.actionText}>Import Deck</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ================= MODAL: TEST HAND SIMULATOR ================= */}
      <Modal
        visible={testHandOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setTestHandOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setTestHandOpen(false)}
          />
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Test Opening Hand</Text>
            <Text style={styles.modalMeta}>
              Hand: {simHand.length} • Remaining: {simLibrary.length} • Lv 1–2 Odds: {activeDeckStats.lv12Odds}%
            </Text>

            <ScrollView style={{ marginTop: 12, maxHeight: 380 }}>
              <View style={styles.visualDeckGrid}>
                {simHand.map((card, idx) => (
                  <Pressable
                    key={`${card.id}-${idx}`}
                    style={styles.simCardTile}
                    onPress={() => {
                      setTestHandOpen(false);
                      setActiveCard(card);
                    }}
                  >
                    <Image
                      source={getImageSource(card.imageUrl)}
                      style={[styles.cardImg, { height: 185 }]}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                    />
                    <Text style={styles.simCardSub} numberOfLines={1}>
                      Lv{card.level || '-'} • {card.baseId}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </ScrollView>

            <View style={styles.modalActions}>
              <Pressable style={styles.removeBtn} onPress={startTestHand}>
                <Text style={styles.actionText}>Mulligan</Text>
              </Pressable>
              <Pressable
                style={[styles.addBtn, simLibrary.length === 0 && styles.tileBtnDisabled]}
                onPress={drawOneSim}
                disabled={simLibrary.length === 0}
              >
                <Text style={styles.actionText}>+ Draw 1</Text>
              </Pressable>
              <Pressable style={styles.closeBtn} onPress={() => setTestHandOpen(false)}>
                <Text style={styles.actionText}>Close</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* ================= MODAL: CARD DETAIL + ALT SWITCHER + BINDER ================= */}
      <Modal
        visible={!!activeCard}
        transparent
        animationType="slide"
        onRequestClose={() => setActiveCard(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setActiveCard(null)}
          />
          {activeCard && (
            <View style={styles.modalCard}>
              <ScrollView showsVerticalScrollIndicator={false}>
                <Image
                  source={getImageSource(activeCard.imageUrl)}
                  style={styles.modalImg}
                  contentFit="contain"
                  cachePolicy="memory-disk"
                />

                {/* Alt-Art Switcher */}
                {activeCardPrintings.length > 1 && (
                  <View style={{ marginBottom: 10 }}>
                    <Text style={styles.altHeader}>
                      Printings ({activeCardPrintings.length})
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                      {activeCardPrintings.map((p) => {
                        const selected = p.id === activeCard.id;
                        return (
                          <Pressable
                            key={p.id}
                            onPress={() => setActiveCard(p)}
                            style={[styles.altThumbWrap, selected && styles.altThumbSelected]}
                          >
                            <Image
                              source={getImageSource(p.imageUrl)}
                              style={styles.altThumbImg}
                              contentFit="cover"
                              cachePolicy="memory-disk"
                            />
                            <Text style={styles.altThumbLabel}>{p.rarity}</Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                )}

                <Text style={styles.modalTitle}>{activeCard.name}</Text>
                <Text style={styles.modalMeta}>
                  {activeCard.baseId} • {activeCard.setCode} • {activeCard.rarity} • {activeCard.color}
                </Text>
                {activeCard.cardType === 'Character' && (
                  <Text style={styles.modalStats}>
                    Lv {activeCard.level}   |   Power {activeCard.power}   |   Range {activeCard.range || '-'}
                  </Text>
                )}

                {/* Clickable Trait Quick-Filter Chips */}
                {activeCardTraits.length > 0 && (
                  <View style={styles.traitRow}>
                    {activeCardTraits.map((trait) => (
                      <Pressable
                        key={trait}
                        onPress={() => handleTraitFilter(trait)}
                        style={styles.traitChip}
                      >
                        <Text style={styles.traitChipText}>{trait}</Text>
                      </Pressable>
                    ))}
                  </View>
                )}

                <Text style={styles.modalEffect}>
                  {activeCard.effectText || 'No effect text.'}
                </Text>

                {/* Binder Owned Tracker */}
                <View style={styles.binderRow}>
                  <Text style={styles.binderLabel}>Owned in Binder</Text>
                  <View style={styles.stepper}>
                    <Pressable
                      style={[styles.tileBtn, !(collection[activeCard.id] > 0) && styles.tileBtnDisabled]}
                      onPress={() => updateOwned(activeCard.id, -1)}
                      disabled={!(collection[activeCard.id] > 0)}
                    >
                      <Text style={styles.tileBtnText}>−</Text>
                    </Pressable>
                    <Text style={styles.stepQty}>{collection[activeCard.id] || 0}</Text>
                    <Pressable
                      style={styles.tileBtn}
                      onPress={() => updateOwned(activeCard.id, 1)}
                    >
                      <Text style={styles.tileBtnText}>+</Text>
                    </Pressable>
                  </View>
                </View>
              </ScrollView>

              <View style={styles.modalActions}>
                {tab === 'decks' && activeDeck ? (
                  <>
                    <Pressable
                      style={styles.removeBtn}
                      onPress={() => {
                        setDeckCover(activeDeck.id, activeCard.imageUrl);
                        showToast('Deck cover updated!');
                      }}
                    >
                      <Text style={styles.actionText}>Cover</Text>
                    </Pressable>
                    <Pressable
                      style={styles.removeBtn}
                      onPress={() => removeCardFromDeck(activeDeck.id, activeCard.id)}
                    >
                      <Text style={styles.actionText}>−</Text>
                    </Pressable>
                    <Pressable
                      style={styles.addBtn}
                      onPress={() => handleAddCard(activeDeck.id, activeCard)}
                    >
                      <Text style={styles.actionText}>
                        + Add ({activeDeck.cards[activeCard.id] || 0})
                      </Text>
                    </Pressable>
                  </>
                ) : (
                  <Pressable
                    style={styles.addBtn}
                    onPress={() => {
                      const card = activeCard;
                      setActiveCard(null);
                      setAddToDeckModalCard(card);
                    }}
                  >
                    <Text style={styles.actionText}>+ Add to Deck...</Text>
                  </Pressable>
                )}
                <Pressable style={styles.closeBtn} onPress={() => setActiveCard(null)}>
                  <Text style={styles.actionText}>Close</Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>
      </Modal>

      {/* ================= MODAL: CHOOSE WHICH DECK TO ADD TO ================= */}
      <Modal
        visible={!!addToDeckModalCard}
        transparent
        animationType="fade"
        onRequestClose={() => setAddToDeckModalCard(null)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setAddToDeckModalCard(null)}
          />
          {addToDeckModalCard && (
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Add to Deck</Text>
              <Text style={styles.modalMeta} numberOfLines={1}>
                {addToDeckModalCard.name} ({addToDeckModalCard.baseId})
              </Text>

              <ScrollView style={{ marginVertical: 12, maxHeight: 280 }}>
                {decks.length === 0 ? (
                  <Text style={styles.emptyText}>
                    No decks yet. Tap below to create one and add this card.
                  </Text>
                ) : (
                  decks.map((d) => {
                    const qty = d.cards[addToDeckModalCard.id] || 0;
                    const { main, rush } = getDeckCounts(d);
                    return (
                      <View key={d.id} style={styles.deckPickerRow}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.deckListName}>{d.name}</Text>
                          <Text style={styles.deckListSub}>
                            Main {main}/50 • Rush {rush}/9
                          </Text>
                        </View>
                        <View style={styles.stepper}>
                          <Pressable
                            style={[styles.tileBtn, qty === 0 && styles.tileBtnDisabled]}
                            onPress={() => removeCardFromDeck(d.id, addToDeckModalCard.id)}
                            disabled={qty === 0}
                          >
                            <Text style={styles.tileBtnText}>−</Text>
                          </Pressable>
                          <Text style={styles.stepQty}>{qty}</Text>
                          <Pressable
                            style={styles.tileBtn}
                            onPress={() => handleAddCard(d.id, addToDeckModalCard)}
                          >
                            <Text style={styles.tileBtnText}>+</Text>
                          </Pressable>
                        </View>
                      </View>
                    );
                  })
                )}
              </ScrollView>

              <View style={styles.modalActions}>
                <Pressable
                  style={styles.addBtn}
                  onPress={() => {
                    const newId = createDeck();
                    handleAddCard(newId, addToDeckModalCard);
                  }}
                >
                  <Text style={styles.actionText}>+ New Deck & Add</Text>
                </Pressable>
                <Pressable
                  style={styles.closeBtn}
                  onPress={() => setAddToDeckModalCard(null)}
                >
                  <Text style={styles.actionText}>Done</Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#090d16' },
  appShell: { flex: 1, width: '100%', maxWidth: 1280, alignSelf: 'center' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  title: { color: '#f8fafc', fontSize: 19, fontWeight: '800' },
  subtitle: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  tabs: { flexDirection: 'row', gap: 5 },
  tabBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#1e293b',
  },
  tabBtnActive: { backgroundColor: '#2563eb' },
  accountBtn: { backgroundColor: '#334155' },
  accountBtnSignedIn: { backgroundColor: '#065f46' },
  tabText: { color: '#f8fafc', fontWeight: '700', fontSize: 12 },
  toast: { backgroundColor: '#2563eb', padding: 8, alignItems: 'center' },
  toastText: { color: '#fff', fontWeight: '700', fontSize: 12 },

  authSwitchRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 12,
    backgroundColor: '#1e293b',
    padding: 4,
    borderRadius: 10,
  },
  authSwitchBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 7,
    alignItems: 'center',
  },
  authSwitchActive: { backgroundColor: '#2563eb' },
  authErrorText: { color: '#f87171', fontSize: 12, fontWeight: '600', marginTop: 10 },
  syncStatusBox: {
    backgroundColor: '#1e293b',
    padding: 12,
    borderRadius: 10,
    marginTop: 12,
    gap: 4,
  },
  syncStatusText: { color: '#4ade80', fontSize: 13, fontWeight: '700' },
  syncNudgeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#172554',
    borderBottomWidth: 1,
    borderBottomColor: '#1d4ed8',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  syncNudgeText: { color: '#bfdbfe', fontSize: 12, fontWeight: '600', flex: 1 },
  syncNudgeActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  syncNudgeBtn: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  syncNudgeBtnText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  syncNudgeClose: { paddingHorizontal: 6, paddingVertical: 4 },
  syncNudgeCloseText: { color: '#93c5fd', fontSize: 13, fontWeight: '700' },

  controls: { padding: 10, gap: 8, borderBottomWidth: 1, borderBottomColor: '#1e293b' },
  searchRow: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  searchInput: {
    backgroundColor: '#111827',
    color: '#f8fafc',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  altToggle: {
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#111827',
  },
  altToggleActive: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  altToggleText: { color: '#f8fafc', fontSize: 12, fontWeight: '700' },
  pillRow: { flexDirection: 'row' },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#334155',
    backgroundColor: '#111827',
    marginRight: 6,
  },
  pillActive: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  pillText: { color: '#f8fafc', fontSize: 12, fontWeight: '600' },
  pillDivider: { width: 1, backgroundColor: '#334155', marginHorizontal: 6 },

  grid: { padding: 8 },
  gridRow: { gap: 8, marginBottom: 8, justifyContent: 'flex-start' },
  cardTile: {
    backgroundColor: '#111827',
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  cardImg: { width: '100%', backgroundColor: '#1e293b' },
  cardMeta: { padding: 6 },
  cardName: { color: '#f8fafc', fontSize: 11, fontWeight: '700' },
  cardSub: { color: '#94a3b8', fontSize: 10, marginTop: 1 },
  qtyBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: '#2563eb',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  qtyBadgeText: { color: '#fff', fontWeight: '800', fontSize: 11 },
  ownedBadge: {
    position: 'absolute',
    top: 6,
    left: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: 1,
    borderColor: '#eab308',
  },
  ownedBadgeText: { color: '#fde047', fontWeight: '800', fontSize: 10 },
  missingBadge: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    backgroundColor: 'rgba(120, 53, 15, 0.92)',
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  missingBadgeText: { color: '#fde68a', fontWeight: '800', fontSize: 9 },
  missingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  missingSummary: { color: '#fbbf24', fontSize: 12, fontWeight: '700' },
  copyMissingBtn: {
    backgroundColor: '#78350f',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  copyMissingText: { color: '#fde68a', fontSize: 11, fontWeight: '700' },

  tileControls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 4,
    backgroundColor: '#0f172a',
  },
  tileBtn: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileBtnDisabled: { opacity: 0.35 },
  tileBtnText: { color: '#f8fafc', fontSize: 16, fontWeight: '800' },
  tileQtyText: { color: '#cbd5e1', fontSize: 10, fontWeight: '700', flex: 1, textAlign: 'center' },

  compactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#111827',
    padding: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#1e293b',
    gap: 10,
  },
  compactRowLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  compactThumb: { width: 34, height: 48, borderRadius: 5, backgroundColor: '#1e293b' },
  compactName: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  compactSub: { color: '#94a3b8', fontSize: 11, marginTop: 2 },

  deckListHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  subHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#0f172a',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  backBtn: { paddingVertical: 6, paddingRight: 12 },
  backBtnText: { color: '#60a5fa', fontSize: 15, fontWeight: '700' },
  pickerTitle: { color: '#f8fafc', fontSize: 15, fontWeight: '800' },
  primaryBtn: {
    backgroundColor: '#2563eb',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  secondaryBtn: {
    backgroundColor: '#334155',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
  },
  primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },

  legalityBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    marginTop: 4,
  },
  legalityText: { fontSize: 11, fontWeight: '700' },

  emptyBox: {
    backgroundColor: '#111827',
    borderRadius: 14,
    padding: 24,
    alignItems: 'center',
    marginTop: 24,
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  emptyTitle: { color: '#f8fafc', fontSize: 17, fontWeight: '800' },
  emptySub: { color: '#94a3b8', fontSize: 13, textAlign: 'center', marginTop: 6, lineHeight: 19 },
  deckCardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#111827',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  deckCoverThumb: { width: 46, height: 64, borderRadius: 6, backgroundColor: '#1e293b' },
  deckCoverEmpty: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#334155' },
  deckCoverEmptyText: { color: '#64748b', fontSize: 11, fontWeight: '800' },
  deckCardTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '800' },

  deckScroll: { padding: 12, paddingBottom: 40 },
  deckHeaderCard: {
    backgroundColor: '#111827',
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
    gap: 10,
  },
  deckNameInput: {
    color: '#f8fafc',
    fontSize: 17,
    fontWeight: '800',
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
    paddingBottom: 6,
  },
  notesInput: {
    backgroundColor: '#0f172a',
    color: '#cbd5e1',
    borderRadius: 8,
    padding: 8,
    fontSize: 12,
    minHeight: 48,
    borderWidth: 1,
    borderColor: '#1e293b',
    textAlignVertical: 'top',
  },
  deckActionRow: { flexDirection: 'row', gap: 6 },
  exportBtn: {
    flex: 1.3,
    backgroundColor: '#2563eb',
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  secondaryActionBtn: {
    flex: 1,
    backgroundColor: '#334155',
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  exportBtnText: { color: '#fff', fontWeight: '700', fontSize: 12 },
  clearBtn: {
    backgroundColor: '#7f1d1d',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
  },
  clearBtnText: { color: '#fecaca', fontWeight: '700', fontSize: 12 },

  statsCard: {
    backgroundColor: '#111827',
    borderRadius: 12,
    padding: 12,
    marginTop: 12,
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  statsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
    gap: 8,
  },
  sectionTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '800', flex: 1 },
  colorRow: { flexDirection: 'row', gap: 4 },
  colorChip: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  colorChipText: { color: '#fff', fontSize: 10, fontWeight: '800' },
  curveChart: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', height: 86 },
  curveCol: { flex: 1, alignItems: 'center', gap: 4 },
  curveCount: { color: '#cbd5e1', fontSize: 10, fontWeight: '700', height: 14 },
  curveBarTrack: {
    width: 18,
    height: 48,
    backgroundColor: '#1e293b',
    borderRadius: 4,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  curveBarFill: { width: '100%', backgroundColor: '#3b82f6', borderRadius: 4 },
  curveLabel: { color: '#94a3b8', fontSize: 10, fontWeight: '600' },
  oddsRow: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
    alignItems: 'center',
  },
  oddsText: { color: '#94a3b8', fontSize: 11, fontWeight: '600' },
  oddsValue: { color: '#38bdf8', fontWeight: '800' },

  sectionHeader: { color: '#f8fafc', fontSize: 15, fontWeight: '800', marginTop: 16, marginBottom: 8 },
  sectionHeaderNoMargin: { color: '#f8fafc', fontSize: 16, fontWeight: '800' },
  emptyText: { color: '#64748b', fontSize: 13, marginBottom: 8 },
  visualDeckGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  deckGridTile: {
    backgroundColor: '#111827',
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  simCardTile: {
    width: '31%',
    backgroundColor: '#111827',
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#334155',
  },
  simCardSub: { color: '#cbd5e1', fontSize: 10, fontWeight: '700', textAlign: 'center', padding: 4 },

  altHeader: { color: '#94a3b8', fontSize: 11, fontWeight: '700', marginBottom: 6 },
  altThumbWrap: {
    width: 48,
    borderRadius: 6,
    overflow: 'hidden',
    borderWidth: 1.5,
    borderColor: '#334155',
    backgroundColor: '#1e293b',
    alignItems: 'center',
  },
  altThumbSelected: { borderColor: '#3b82f6' },
  altThumbImg: { width: 48, height: 64 },
  altThumbLabel: { color: '#f8fafc', fontSize: 9, fontWeight: '700', paddingVertical: 2 },

  traitRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  traitChip: {
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#3b82f6',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  traitChipText: { color: '#93c5fd', fontSize: 11, fontWeight: '700' },

  binderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1e293b',
    padding: 10,
    borderRadius: 10,
    marginTop: 10,
  },
  binderLabel: { color: '#fde047', fontWeight: '700', fontSize: 13 },

  deckPickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 10,
    backgroundColor: '#1e293b',
    marginBottom: 8,
  },
  deckListName: { color: '#f8fafc', fontWeight: '700', fontSize: 14 },
  deckListSub: { color: '#94a3b8', fontSize: 11, marginTop: 2 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepQty: { color: '#f8fafc', fontWeight: '800', fontSize: 14, minWidth: 18, textAlign: 'center' },
  deleteDeckBtn: { backgroundColor: '#7f1d1d', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.8)',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: {
    backgroundColor: '#0f172a',
    borderRadius: 16,
    padding: 16,
    maxHeight: '88%',
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    borderWidth: 1,
    borderColor: '#334155',
  },
  modalImg: { width: '100%', height: 320, marginBottom: 10, borderRadius: 10 },
  modalTitle: { color: '#f8fafc', fontSize: 18, fontWeight: '800' },
  modalMeta: { color: '#94a3b8', fontSize: 12, marginTop: 4 },
  modalStats: { color: '#38bdf8', fontSize: 13, fontWeight: '700', marginTop: 8 },
  modalEffect: {
    color: '#e2e8f0',
    fontSize: 13,
    lineHeight: 19,
    marginTop: 10,
    backgroundColor: '#1e293b',
    padding: 10,
    borderRadius: 8,
  },
  modalActions: { flexDirection: 'row', gap: 8, marginTop: 14 },
  addBtn: { flex: 1, backgroundColor: '#2563eb', padding: 12, borderRadius: 10, alignItems: 'center' },
  removeBtn: { backgroundColor: '#334155', padding: 12, borderRadius: 10, alignItems: 'center' },
  closeBtn: { backgroundColor: '#1e293b', padding: 12, borderRadius: 10, alignItems: 'center' },
  actionText: { color: '#fff', fontWeight: '700', fontSize: 13 },

  footerBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: '#1e293b',
    backgroundColor: '#090d16',
  },
  footerCopy: { color: '#64748b', fontSize: 11 },
  footerLinks: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  footerLinkText: { color: '#94a3b8', fontSize: 11, fontWeight: '700' },
  footerDot: { color: '#475569', fontSize: 11 },
  infoHeading: { color: '#f8fafc', fontSize: 14, fontWeight: '800', marginTop: 4 },
  infoBody: { color: '#cbd5e1', fontSize: 13, lineHeight: 19 },
});
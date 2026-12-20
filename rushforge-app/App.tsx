import React, { useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  Share,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import * as Sharing from 'expo-sharing';
import ViewShot from 'react-native-view-shot';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import rawCards from './assets/cards.json';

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

const ALL_CARDS = rawCards as Card[];
const CARD_MAP = new Map(ALL_CARDS.map((c) => [c.id, c]));
const BASE_ID_MAP = new Map<string, Card>();
const PRINTINGS_BY_BASE = new Map<string, Card[]>();

for (const c of ALL_CARDS) {
  const key = c.baseId.toUpperCase();
  if (!BASE_ID_MAP.has(key)) BASE_ID_MAP.set(key, c);
  const list = PRINTINGS_BY_BASE.get(c.baseId) || [];
  list.push(c);
  PRINTINGS_BY_BASE.set(c.baseId, list);
}

const IMAGE_HEADERS = { Referer: 'https://www.marvelherorush.com/' };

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
};

const useDeckStore = create<DeckStore>()(
  persist(
    (set, get) => ({
      decks: [],
      collection: {},
      createDeck: (name, initialCards = {}) => {
        const id = `deck-${Date.now()}`;
        const num = get().decks.length + 1;
        const deckName = name?.trim() || `Deck ${num}`;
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
              name: `${orig.name} (Copy)`,
              cards: { ...orig.cards },
            },
          ],
        }));
        return id;
      },
      renameDeck: (deckId, name) =>
        set((s) => ({
          decks: s.decks.map((d) => (d.id === deckId ? { ...d, name } : d)),
        })),
      setDeckCover: (deckId, imageUrl) =>
        set((s) => ({
          decks: s.decks.map((d) => (d.id === deckId ? { ...d, coverUrl: imageUrl } : d)),
        })),
      setDeckNotes: (deckId, notes) =>
        set((s) => ({
          decks: s.decks.map((d) => (d.id === deckId ? { ...d, notes } : d)),
        })),
      deleteDeck: (deckId) =>
        set((s) => ({
          decks: s.decks.filter((d) => d.id !== deckId),
        })),
      addCardToDeck: (deckId, card) => {
        const { decks } = get();
        const target = decks.find((d) => d.id === deckId);
        if (!target) return 'Deck not found';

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

export default function App() {
  const [tab, setTab] = useState<'cards' | 'decks' | 'binder'>('cards');

  // Filters & Sort
  const [query, setQuery] = useState('');
  const [selectedSet, setSelectedSet] = useState('ALL');
  const [selectedColor, setSelectedColor] = useState('ALL');
  const [selectedLevel, setSelectedLevel] = useState('ALL');
  const [selectedType, setSelectedType] = useState<'ALL' | 'Character' | 'RushPoint'>('ALL');
  const [selectedRarity, setSelectedRarity] = useState('ALL');
  const [selectedRange, setSelectedRange] = useState('ALL');
  const [sortBy, setSortBy] = useState<SortKey>('ID');
  const [hideAltArts, setHideAltArts] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(false);

  // Deck Manager state
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(null);
  const [isAddingCards, setIsAddingCards] = useState(false);
  const deckShotRef = useRef<ViewShot | null>(null);

  // Modals & Toast
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [addToDeckModalCard, setAddToDeckModalCard] = useState<Card | null>(null);
  const [newDeckModalOpen, setNewDeckModalOpen] = useState(false);
  const [newDeckName, setNewDeckName] = useState('');
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importName, setImportName] = useState('');
  const [toast, setToast] = useState<string | null>(null);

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
  } = useDeckStore();

  const collection = rawCollection || {};

  const activeDeck = useMemo(
    () => decks.find((d) => d.id === selectedDeckId) || null,
    [decks, selectedDeckId]
  );

  const sets = useMemo(
    () => ['ALL', ...Array.from(new Set(ALL_CARDS.map((c) => c.setCode))).sort()],
    []
  );
  const rarities = useMemo(
    () =>
      [
        'ALL',
        ...Array.from(new Set(ALL_CARDS.map((c) => c.rarity).filter(Boolean))).sort(
          (a, b) => (RARITY_RANK[b] || 0) - (RARITY_RANK[a] || 0)
        ),
      ],
    []
  );
  const ranges = useMemo(
    () => ['ALL', ...Array.from(new Set(ALL_CARDS.map((c) => c.range).filter(Boolean) as string[])).sort()],
    []
  );

  const colors = ['ALL', 'Red', 'Blue', 'Yellow', 'Green', 'Purple', 'Orange'];
  const levels = ['ALL', '1', '2', '3', '4', '5', '6', '7+'];

  const activeFilterCount = [
    selectedSet !== 'ALL',
    selectedColor !== 'ALL',
    selectedLevel !== 'ALL',
    selectedType !== 'ALL',
    selectedRarity !== 'ALL',
    selectedRange !== 'ALL',
    sortBy !== 'ID',
  ].filter(Boolean).length;

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    const seenBase = new Set<string>();
    const list = ALL_CARDS.filter((c) => {
      if (tab === 'binder' && !(collection[c.id] > 0)) return false;
      if (hideAltArts && tab !== 'binder') {
        if (seenBase.has(c.baseId)) return false;
        seenBase.add(c.baseId);
      }
      if (selectedSet !== 'ALL' && c.setCode !== selectedSet) return false;
      if (selectedColor !== 'ALL' && c.color !== selectedColor) return false;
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
    tab,
    collection,
    query,
    selectedSet,
    selectedColor,
    selectedLevel,
    selectedType,
    selectedRarity,
    selectedRange,
    sortBy,
    hideAltArts,
  ]);

  const totalOwnedCopies = useMemo(
    () => Object.values(collection).reduce((s, n) => s + n, 0),
    [collection]
  );

  const activeDeckStats = useMemo(() => {
    if (!activeDeck) {
      return {
        mainEntries: [],
        rushEntries: [],
        mainCount: 0,
        rushCount: 0,
        missingCount: 0,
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
    for (const { card, qty } of entries) {
      const owned = collection[card.id] || 0;
      if (owned < qty) missing += qty - owned;
    }

    return {
      mainEntries: main,
      rushEntries: rush,
      mainCount: main.reduce((s, e) => s + e.qty, 0),
      rushCount: rush.reduce((s, e) => s + e.qty, 0),
      missingCount: missing,
      levelCurve: curve,
      colorCounts: cCounts,
    };
  }, [activeDeck, collection]);

  const maxCurveVal = Math.max(1, ...Object.values(activeDeckStats.levelCurve));

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2200);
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
    const lines = [
      `=== ${activeDeck.name} ===`,
      `Main Deck (${mainCount}/50):`,
      ...mainEntries.map((e) => `${e.qty}x ${e.card.name} (${e.card.baseId})`),
      '',
      `Rush Points (${rushCount}/9):`,
      ...rushEntries.map((e) => `${e.qty}x ${e.card.name} (${e.card.baseId})`),
    ];
    await Share.share({ message: lines.join('\n') });
  };

  const handleExportImage = async () => {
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

  const resetFilters = () => {
    setSelectedSet('ALL');
    setSelectedColor('ALL');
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
            <Text style={styles.altToggleText}>{hideAltArts ? 'No Alts' : 'Alts'}</Text>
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
          {/* Sets */}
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

          {/* Colors + Type */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.pillRow}>
            {colors.map((c) => (
              <Pressable
                key={c}
                onPress={() => setSelectedColor(c)}
                style={[
                  styles.pill,
                  selectedColor === c && {
                    backgroundColor: COLOR_HEX[c] || '#2563eb',
                    borderColor: COLOR_HEX[c] || '#2563eb',
                  },
                ]}
              >
                <Text style={styles.pillText}>{c}</Text>
              </Pressable>
            ))}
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

          {/* Level + Rarity + Range */}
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

          {/* Sort + Reset */}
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
      <View key={card.id} style={styles.deckGridTile}>
        <Pressable onPress={() => setActiveCard(card)}>
          <Image
            source={{ uri: card.imageUrl, headers: IMAGE_HEADERS }}
            style={styles.cardImg}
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

  const activeLegality = getLegalityStatus(activeDeckStats.mainCount, activeDeckStats.rushCount);
  const activeCardPrintings = activeCard ? PRINTINGS_BY_BASE.get(activeCard.baseId) || [] : [];

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />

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
        </View>
      </View>

      {toast && (
        <View style={styles.toast}>
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      )}

      {/* ================= TAB 1 & 3: CARD VIEWER / BINDER ================= */}
      {(tab === 'cards' || tab === 'binder') && (
        <>
          {renderFilterBar()}
          <FlatList
            data={filteredCards}
            keyExtractor={(item) => item.id}
            numColumns={3}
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
                <Pressable style={styles.cardTile} onPress={() => setActiveCard(item)}>
                  <View>
                    <Image
                      source={{ uri: item.imageUrl, headers: IMAGE_HEADERS }}
                      style={styles.cardImg}
                      contentFit="cover"
                      cachePolicy="memory-disk"
                      transition={120}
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
            <View style={{ flexDirection: 'row', gap: 8 }}>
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
                      source={{ uri: coverUrl, headers: IMAGE_HEADERS }}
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
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable style={styles.secondaryBtn} onPress={startTestHand}>
                <Text style={styles.primaryBtnText}>Test Hand</Text>
              </Pressable>
              <Pressable style={styles.primaryBtn} onPress={() => setIsAddingCards(true)}>
                <Text style={styles.primaryBtnText}>+ Add Cards</Text>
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
                <Text style={styles.missingSummary}>
                  Binder check: missing {activeDeckStats.missingCount} card(s)
                </Text>
              )}

              <View style={styles.deckActionRow}>
                <Pressable style={styles.exportBtn} onPress={handleExportImage}>
                  <Text style={styles.exportBtnText}>Save Image</Text>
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
                {/* Level Curve & Color Breakdown */}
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
                </View>

                {/* Main Deck */}
                <Text style={styles.sectionHeader}>
                  Main Deck ({activeDeckStats.mainCount}/50)
                </Text>
                {activeDeckStats.mainEntries.length === 0 ? (
                  <Text style={styles.emptyText}>Tap "+ Add Cards" above to build your deck.</Text>
                ) : (
                  <View style={styles.visualDeckGrid}>
                    {activeDeckStats.mainEntries.map(({ card, qty }) =>
                      renderDeckGridCard(activeDeck.id, card, qty)
                    )}
                  </View>
                )}

                {/* Rush Points */}
                <Text style={[styles.sectionHeader, { marginTop: 18 }]}>
                  Rush Points ({activeDeckStats.rushCount}/9)
                </Text>
                {activeDeckStats.rushEntries.length === 0 ? (
                  <Text style={styles.emptyText}>No Rush Point cards added yet.</Text>
                ) : (
                  <View style={styles.visualDeckGrid}>
                    {activeDeckStats.rushEntries.map(({ card, qty }) =>
                      renderDeckGridCard(activeDeck.id, card, qty)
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
              </Text>
            </View>
            <Pressable style={styles.primaryBtn} onPress={() => setIsAddingCards(false)}>
              <Text style={styles.primaryBtnText}>Done</Text>
            </Pressable>
          </View>

          {renderFilterBar()}

          <FlatList
            data={filteredCards}
            keyExtractor={(item) => item.id}
            numColumns={3}
            contentContainerStyle={styles.grid}
            columnWrapperStyle={styles.gridRow}
            initialNumToRender={15}
            maxToRenderPerBatch={15}
            windowSize={7}
            renderItem={({ item }) => {
              const qty = activeDeck.cards[item.id] || 0;
              return (
                <View style={styles.cardTile}>
                  <Pressable onPress={() => setActiveCard(item)}>
                    <Image
                      source={{ uri: item.imageUrl, headers: IMAGE_HEADERS }}
                      style={styles.cardImg}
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

      {/* ================= MODAL: CREATE NEW DECK ================= */}
      <Modal
        visible={newDeckModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setNewDeckModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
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
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Test Opening Hand</Text>
            <Text style={styles.modalMeta}>
              Hand: {simHand.length}   •   Remaining Main Deck: {simLibrary.length}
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
                      source={{ uri: card.imageUrl, headers: IMAGE_HEADERS }}
                      style={styles.cardImg}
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
          {activeCard && (
            <View style={styles.modalCard}>
              <ScrollView showsVerticalScrollIndicator={false}>
                <Image
                  source={{ uri: activeCard.imageUrl, headers: IMAGE_HEADERS }}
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
                              source={{ uri: p.imageUrl, headers: IMAGE_HEADERS }}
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
                {!!activeCard.feature && (
                  <Text style={styles.modalFeature}>Traits: {activeCard.feature}</Text>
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
  tabText: { color: '#f8fafc', fontWeight: '700', fontSize: 12 },
  toast: { backgroundColor: '#2563eb', padding: 8, alignItems: 'center' },
  toastText: { color: '#fff', fontWeight: '700', fontSize: 12 },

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
  gridRow: { gap: 8, marginBottom: 8 },
  cardTile: {
    flex: 1,
    backgroundColor: '#111827',
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#1e293b',
  },
  cardImg: { width: '100%', aspectRatio: 0.72, backgroundColor: '#1e293b' },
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
  missingSummary: { color: '#fbbf24', fontSize: 12, fontWeight: '700' },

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
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  secondaryBtn: {
    backgroundColor: '#334155',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  primaryBtnText: { color: '#fff', fontWeight: '700', fontSize: 13 },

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
    paddingHorizontal: 12,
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

  sectionHeader: { color: '#f8fafc', fontSize: 15, fontWeight: '800', marginTop: 16, marginBottom: 8 },
  sectionHeaderNoMargin: { color: '#f8fafc', fontSize: 16, fontWeight: '800' },
  emptyText: { color: '#64748b', fontSize: 13, marginBottom: 8 },
  visualDeckGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  deckGridTile: {
    width: '31.5%',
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
    borderWidth: 1,
    borderColor: '#334155',
  },
  modalImg: { width: '100%', height: 320, marginBottom: 10, borderRadius: 10 },
  modalTitle: { color: '#f8fafc', fontSize: 18, fontWeight: '800' },
  modalMeta: { color: '#94a3b8', fontSize: 12, marginTop: 4 },
  modalStats: { color: '#38bdf8', fontSize: 13, fontWeight: '700', marginTop: 8 },
  modalFeature: { color: '#cbd5e1', fontSize: 12, marginTop: 6 },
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
});

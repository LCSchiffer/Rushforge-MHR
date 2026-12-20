import fs from 'fs';

let code = fs.readFileSync('App.tsx', 'utf8');

if (!code.includes('@react-native-async-storage/async-storage')) {
  code = code.replace(
    "import { create } from 'zustand';",
    "import AsyncStorage from '@react-native-async-storage/async-storage';\nimport { create } from 'zustand';\nimport { createJSONStorage, persist } from 'zustand/middleware';"
  );
  code = code.replace(
    'const useDeckStore = create<DeckStore>((set, get) => ({',
    'const useDeckStore = create<DeckStore>()(\n  persist(\n    (set, get) => ({'
  );
  code = code.replace(
    '}));\n\nfunction getDeckCounts',
    "}),\n    {\n      name: 'rushforge-decks-v1',\n      storage: createJSONStorage(() => AsyncStorage),\n    }\n  )\n);\n\nfunction getDeckCounts"
  );
  fs.writeFileSync('App.tsx', code);
  console.log('Patched App.tsx with AsyncStorage!');
} else {
  console.log('AsyncStorage is already in App.tsx.');
}

// Environment + color scheme definitions.
export const THEMES = {
  classic: {
    name: 'Classic Library',
    background: '#120c08', fog: 0.028, env: 0.55, exposure: 0.95, bloom: [0.3, 0.4, 1.25],
    tiles: { light: '#f0d9b5', dark: '#b58863', tex: 'wood' },
    frame: { color: '#5a3820', roughness: 0.5, metalness: 0.05, tex: 'wood' },
    labels: 'rgba(240,217,181,0.85)',
    inlay: ['#c9a25a', '#c9a25a'], inlayGlow: 1.0,
    hemi: ['#ffe9cf', '#2b1d12', 0.45], key: ['#ffe6c4', 2.0],
    rims: [['#ffb066', 7, [-7, 4, -2]], ['#ff9a55', 6, [7, 4, 2]]],
    accent: { w: '#f5cf7a', b: '#d0503a' }, ringGlow: 0.7,
    pieces: {
      w: {
        color: '#e2d3b8', roughness: 0.4, metalness: 0, clearcoat: 0.5, emissive: '#000000', emissiveIntensity: 0,
      },
      b: {
        color: '#2a1f1a', roughness: 0.3, metalness: 0.05, clearcoat: 0.9, emissive: '#000000', emissiveIntensity: 0,
      },
    },
    motes: { a: '#ffdcae', b: '#fff0d8', speed: 0.06, size: 0.55, opacity: 0.35 },
    world: 'library',
  },
  arcane: {
    name: 'Arcane Void',
    background: '#07050c', fog: 0.035, env: 0.55, exposure: 1.05, bloom: [0.6, 0.4, 1.0],
    tiles: { light: '#d8ccb8', dark: '#3a3046', tex: 'marble' },
    frame: { color: '#1b1420', roughness: 0.4, metalness: 0.7, tex: null },
    labels: 'rgba(255,220,170,0.6)',
    inlay: ['#b34dff', '#ffc65c'], inlayGlow: 1.8,
    hemi: ['#9fb4ff', '#1a0d10', 0.35], key: ['#fff1dc', 2.1],
    rims: [['#ffc65c', 9, [-7, 5, 8]], ['#b34dff', 14, [7, 5, -8]]],
    accent: { w: '#ffc65c', b: '#b34dff' }, ringGlow: 2.2,
    pieces: {
      w: {
        color: '#cfc2ac', roughness: 0.32, metalness: 0.05, clearcoat: 0.8, emissive: '#000000', emissiveIntensity: 0,
      },
      b: {
        color: '#17121f', roughness: 0.22, metalness: 0.65, clearcoat: 1, emissive: '#1a0630', emissiveIntensity: 0.6,
      },
    },
    motes: { a: '#ff9933', b: '#bf59ff', speed: 0.3, size: 1, opacity: 0.8 },
    world: 'void',
  },
  volcanic: {
    name: 'Volcanic Forge',
    background: '#120503', fog: 0.04, env: 0.4, exposure: 1.1, bloom: [0.7, 0.45, 0.95],
    tiles: { light: '#8f857c', dark: '#2a2221', tex: 'stone' },
    frame: { color: '#1c1512', roughness: 0.9, metalness: 0.1, tex: 'stone' },
    labels: 'rgba(255,170,110,0.75)',
    inlay: ['#ff3b1f', '#ffa13c'], inlayGlow: 2.2,
    hemi: ['#ff9a6a', '#200805', 0.35], key: ['#ffd1a8', 1.8],
    rims: [['#ff6a1a', 16, [-6, -1.2, 6]], ['#ff2a0a', 16, [6, -1.2, -6]]],
    accent: { w: '#ffa13c', b: '#ff3b1f' }, ringGlow: 2.4,
    pieces: {
      w: {
        color: '#d9d2c8', roughness: 0.42, metalness: 0, clearcoat: 0.3, emissive: '#000000', emissiveIntensity: 0,
      },
      b: {
        color: '#141010', roughness: 0.12, metalness: 0.3, clearcoat: 1, emissive: '#2a0500', emissiveIntensity: 0.6,
      },
    },
    motes: { a: '#ff7a1a', b: '#ffb347', speed: 0.5, size: 1.1, opacity: 0.9 },
    world: 'volcano',
  },
};

// Board color overrides, independent of the environment.
export const BOARD_COLORS = {
  theme: null,
  classic: ['#f0d9b5', '#b58863'],
  tournament: ['#eeeed2', '#769656'],
  ocean: ['#dee3e6', '#8ca2ad'],
  marble: ['#e8e6e1', '#6e6a66'],
};

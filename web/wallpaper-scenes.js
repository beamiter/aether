// The scene IDs are persisted independently of terminal colors and motion.
export const WALLPAPER_SCENES = Object.freeze([
  ['aura', 'Aura', '光晕', []],
  ['winter', 'Winter', '冬雪', ['冬日', '冬季']],
  ['christmas', 'Christmas', '圣诞', ['圣诞节']],
  ['rain', 'Rain', '雨夜', ['雨幕']],
  ['aurora', 'Aurora', '极光', ['北极光']],
  ['sakura', 'Sakura', '樱花', []],
  ['ocean', 'Ocean', '深海', ['海洋']],
  ['meteors', 'Meteors', '流星雨', ['流星']],
  ['daylight', 'Daylight', '日光', ['昼夜']],
  ['dunes', 'Dunes', '沙丘', []],
  ['fireflies', 'Fireflies', '萤火虫', ['萤火']],
  ['orbit', 'Orbit', '星轨', ['轨道']],
].map(([id, name, chinese, aliases]) => Object.freeze({id, name, chinese,
  names: Object.freeze([id, chinese, ...aliases])})));

const controls = new Map([
  ['toggle', 'toggle'], ['motion', 'motion'], ['next', 'next'], ['previous', 'previous'],
  ['show', 'show'], ['hide', 'hide'], ['显示', 'show'], ['隐藏', 'hide'],
]);

// null leaves ordinary command search intact. A wallpaper scope always owns
// its query, including misspellings, and cannot fall back to another command.
export function wallpaperQuery(text) {
  const raw = text.trim().toLowerCase();
  const scope = /^(?:wallpaper|壁纸)[:：]\s*(.*)$/u.exec(raw);
  const term = scope ? scope[1].trim() : raw;
  if (scope && controls.has(term)) return ['wallpaper:' + controls.get(term)];
  const exact = WALLPAPER_SCENES.find(scene => scene.names.includes(term));
  if (exact) return ['wallpaper:' + exact.id];
  if (!scope) return null;
  return WALLPAPER_SCENES.filter(scene => scene.names.some(name => name.includes(term)))
    .map(scene => 'wallpaper:' + scene.id);
}

// Logical render resolution. The canvas is drawn at this size and scaled by CSS,
// so the on-screen preview and the exported MP4 are pixel-identical.
export const LOGW = 1920;
export const LOGH = 1080;

// Settings every style shares. Each style's own defaults and controls live in
// its module under js/styles/.
export const SHARED_DEFAULTS = {
  order: 'ordered',  // 'ordered' | 'shuffle' (the app sorts and groups; a style only needs to know whether to shuffle)
  fps: 30,           // export frame rate
  song: null,        // { duration, bpm, period, beats, bar } once a song is added (js/beats.js)
  beatSync: true,    // change pages on the song's beats, in styles that have pages
  fitSong: false,    // stretch the show to the length of the song
  songInFile: true,  // put the song in the exported MP4
};
export const SHARED_CONTROLS = [
  { group: 'Export' },
  { key: 'fps', label: 'Frame rate', min: 15, max: 60, step: 1, fmt: v => Math.round(v) + ' fps' },
];

// Placeholder tiles shown before any photos are loaded.
const PH_ASPECTS = [[4,3],[3,4],[16,9],[1,1],[3,2],[2,3],[5,4],[9,16],[3,2],[4,3],[3,4],[16,9],[4,3],[2,3]];
const PH_COLORS = [
  ['#c2703f','#7a2f1c'],['#3f6cc2','#1c2f7a'],['#4fa37a','#1c5a3f'],['#b24fa3','#5a1c4f'],
  ['#c2a63f','#7a5f1c'],['#5f4fc2','#2c1c7a'],['#4fc2b6','#1c5a55'],['#c24f6c','#7a1c33'],
];
export function placeholderSet(){
  return PH_ASPECTS.map((a,i) => ({
    placeholder: true,
    aspect: a[0]/a[1],
    c: PH_COLORS[i % PH_COLORS.length],
    n: i+1,
  }));
}

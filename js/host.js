// Photodrift can be opened by another app on the same site (a "host"), which hands it the photos and
// songs for one video and takes the finished MP4 back, so nothing has to be picked or carried by hand.
//
//   index.html?host=<url>      <url> is fetched as JSON; it must be on this page's own origin.
//
// The manifest:
//   { host: "UpdateHub", name: "Summer Trip", title: "Summer Trip",
//     photos: [{ url, name, time }],            time = ms since 1970, used when a photo has no EXIF date
//     songs:  [{ url, name, ext, pick, id, group }],   pick = load this one straight away (several: in this order); group = a heading in the list
//             a song may have { prepare: { url, body } } in place of url: body is POSTed there as JSON when the song is
//             chosen (the host may need a while to fetch it) and the answer is { url, ext }
//     choose: { url, body },                    optional: when the songs in use change, { ...body, songs: [ids in playing order], song: the first } is POSTed here as JSON
//     skipped: 3,                               photos left out because a browser cannot draw them
//     state:  {...} or null,                    whatever was last sent to `remember`, handed back as it was
//     remember: { url, body },                  optional: { ...body, state } is POSTed here as JSON a moment after each change
//     save:   { url, label } }                  the MP4 is POSTed here (Content-Type video/mp4); answers { name, path }
//
// Without ?host this file does nothing and Photodrift is the stand-alone page it always was.

export async function readHost(){
  const given = new URLSearchParams(location.search).get('host');
  if (!given) return null;
  const url = new URL(given, location.href);
  if (url.origin !== location.origin) throw new Error('The host must be on this site.');   // never fetch or post elsewhere
  const r = await fetch(url);
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'The host gave no photos.');
  const own = u => { const x = new URL(u, location.href); if (x.origin !== location.origin) throw new Error('The host must be on this site.'); return x.href; };
  return {
    host: String(d.host || 'the host'), name: String(d.name || ''), title: String(d.title || ''), skipped: d.skipped | 0,
    photos: (d.photos || []).map(p => ({ url: own(p.url), name: String(p.name || 'photo'), time: +p.time || 0 })),
    songs: (d.songs || []).filter(s => s.url || (s.prepare && s.prepare.url)).map(s => ({ url: s.url ? own(s.url) : '', prepare: s.url || !s.prepare ? null : { url: own(s.prepare.url), body: s.prepare.body || {} }, name: String(s.name || 'song'), ext: String(s.ext || 'mp3'), pick: !!s.pick, id: String(s.id || ''), group: String(s.group || '') })),
    choose: d.choose && d.choose.url ? { url: own(d.choose.url), body: d.choose.body && typeof d.choose.body === 'object' ? d.choose.body : {} } : null,
    state: d.state && typeof d.state === 'object' ? d.state : null,
    remember: d.remember && d.remember.url ? { url: own(d.remember.url), body: d.remember.body && typeof d.remember.body === 'object' ? d.remember.body : {} } : null,
    save: d.save && d.save.url ? { url: own(d.save.url), label: String(d.save.label || 'Save') } : null,
  };
}

// One loader per photo: called when the page is ready to take that photo, it fetches it as a File.
// Fetching and preparing then overlap, and the photos go through the same path as picked files.
export function photoLoaders(photos){
  return photos.map(p => async () => {
    const blob = await (await fetch(p.url)).blob();
    return new File([blob], p.name, { type: blob.type || 'image/jpeg', lastModified: p.time || Date.now() });
  });
}

// A song the host has still to fetch: ask for it, wait, and remember where it is.
export async function prepareHostSong(s){
  if (s.url) return s;
  const r = await fetch(s.prepare.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s.prepare.body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.url) throw new Error(d.error || 'The host could not get that song.');
  const x = new URL(d.url, location.href);
  if (x.origin !== location.origin) throw new Error('The host must be on this site.');
  s.url = x.href; s.ext = String(d.ext || s.ext || 'mp3'); s.prepare = null;
  return s;
}

// Tell the host which of its songs are in use, in playing order, so its own pages agree with this one. Best effort.
export async function tellHostSong(choose, ids){
  const r = await fetch(choose.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...choose.body, song: ids[0] || '', songs: ids }) });
  if (!r.ok) throw new Error('The host did not take the song choice.');
  return r.json().catch(() => ({}));
}

// Ask the host to keep this project's work (any JSON), which it hands back as `state` next time.
export async function rememberOnHost(remember, state, leaving){
  const r = await fetch(remember.url, { method: 'POST', keepalive: !!leaving, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...remember.body, state }) });
  if (!r.ok) throw new Error('The host did not keep the work.');
}

export async function saveToHost(save, blob){
  const r = await fetch(save.url, { method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: blob });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'The host could not save the video.');
  return d;
}

/**
 * export.js — hand the cut to another editor.
 *
 * Builds a sequence of the kept segments that references the original media
 * file, in three interchange formats:
 *   - FCP7 XML (xmeml)  → Premiere Pro, DaVinci Resolve
 *   - FCPXML 1.9        → Final Cut Pro, DaVinci Resolve
 *   - CMX3600 EDL       → almost anything
 * Only cuts travel; bleeps, mutes and audio processing are render-only.
 */

import { timebase, tc } from './util.js';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function rate(fps) {
  const tb = timebase(fps);
  const ntsc = Math.abs(fps - (tb * 1000) / 1001) < 0.02 && Math.abs(fps - tb) > 0.005;
  return { tb, ntsc, real: ntsc ? (tb * 1000) / 1001 : tb };
}

/** Kept segments as whole-frame source ranges laid end to end on the timeline. */
function clips(keeps, real) {
  const out = [];
  let at = 0;
  for (const k of keeps) {
    const a = Math.round(k.start * real), b = Math.round(k.end * real);
    if (b <= a) continue;
    out.push({ in: a, out: b, start: at, end: at + (b - a) });
    at += b - a;
  }
  return { clips: out, total: at };
}

function fileUrl(path, host = '') {
  let p = String(path || '').replace(/\\/g, '/');
  if (!p.startsWith('/')) p = '/' + p;
  return `file://${host}${encodeURI(p)}`;
}

const baseName = path => String(path || '').split(/[\\/]/).pop();

export function buildXmeml({ name, mediaPath, meta, keeps, duration }) {
  const r = rate(meta?.fps || 30);
  const { clips: cs, total } = clips(keeps, r.real);
  const srcFrames = Math.round(duration * r.real);
  const hasVideo = meta?.has_video !== false;
  const w = meta?.width || 1920, h = meta?.height || 1080;
  const sr = meta?.sample_rate || 48000;
  const rateXml = `<rate><timebase>${r.tb}</timebase><ntsc>${r.ntsc ? 'TRUE' : 'FALSE'}</ntsc></rate>`;
  const file = baseName(mediaPath);

  const fileXml = `<file id="file-1">
            <name>${esc(file)}</name>
            <pathurl>${esc(fileUrl(mediaPath, 'localhost'))}</pathurl>
            ${rateXml}
            <duration>${srcFrames}</duration>
            <media>
              ${hasVideo ? `<video><samplecharacteristics>${rateXml}<width>${w}</width><height>${h}</height></samplecharacteristics></video>` : ''}
              <audio><samplecharacteristics><depth>16</depth><samplerate>${sr}</samplerate></samplecharacteristics><channelcount>2</channelcount></audio>
            </media>
          </file>`;

  let fileWritten = false;
  const item = (c, i, kind) => {
    const id = `${kind}-${i + 1}`;
    const f = fileWritten ? '<file id="file-1"/>' : fileXml;
    fileWritten = true;
    const links = hasVideo ? ['video', 'audio'].map(k => `
          <link><linkclipref>${k}-${i + 1}</linkclipref><mediatype>${k}</mediatype><trackindex>1</trackindex><clipindex>${i + 1}</clipindex></link>`).join('') : '';
    return `
        <clipitem id="${id}">
          <name>${esc(file)}</name>
          <enabled>TRUE</enabled>
          <duration>${srcFrames}</duration>
          ${rateXml}
          <start>${c.start}</start><end>${c.end}</end>
          <in>${c.in}</in><out>${c.out}</out>
          ${f}${kind === 'audio' ? `
          <sourcetrack><mediatype>audio</mediatype><trackindex>1</trackindex></sourcetrack>` : ''}${links}
        </clipitem>`;
  };

  const videoTrack = hasVideo ? `<track>${cs.map((c, i) => item(c, i, 'video')).join('')}
      </track>` : '';
  const audioTrack = `<track>${cs.map((c, i) => item(c, i, 'audio')).join('')}
      </track>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
  <sequence id="sequence-1">
    <name>${esc(name)}</name>
    <duration>${total}</duration>
    ${rateXml}
    <timecode>${rateXml}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>
    <media>
      <video>
        <format><samplecharacteristics>${rateXml}<width>${w}</width><height>${h}</height><pixelaspectratio>square</pixelaspectratio></samplecharacteristics></format>
        ${videoTrack}
      </video>
      <audio>
        <format><samplecharacteristics><depth>16</depth><samplerate>${sr}</samplerate></samplecharacteristics></format>
        ${audioTrack}
      </audio>
    </media>
  </sequence>
</xmeml>
`;
}

export function buildFcpxml({ name, mediaPath, meta, keeps, duration }) {
  const r = rate(meta?.fps || 30);
  const { clips: cs, total } = clips(keeps, r.real);
  const num = r.ntsc ? 1001 : 1, den = r.ntsc ? r.tb * 1000 : r.tb;
  const time = frames => (frames === 0 ? '0s' : `${frames * num}/${den}s`);
  const srcFrames = Math.round(duration * r.real);
  const hasVideo = meta?.has_video !== false;
  const file = baseName(mediaPath);

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
    <format id="r1" frameDuration="${num}/${den}s" width="${meta?.width || 1920}" height="${meta?.height || 1080}"/>
    <asset id="r2" name="${esc(file)}" start="0s" duration="${time(srcFrames)}" hasVideo="${hasVideo ? 1 : 0}" hasAudio="1" format="r1" audioSources="1" audioChannels="${meta?.channels || 2}" audioRate="${meta?.sample_rate || 48000}">
      <media-rep kind="original-media" src="${esc(fileUrl(mediaPath))}"/>
    </asset>
  </resources>
  <library>
    <event name="WordLevel">
      <project name="${esc(name)}">
        <sequence format="r1" duration="${time(total)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
          <spine>${cs.map(c => `
            <asset-clip ref="r2" name="${esc(file)}" offset="${time(c.start)}" start="${time(c.in)}" duration="${time(c.out - c.in)}" tcFormat="NDF"/>`).join('')}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}

export function buildEdl({ name, mediaPath, meta, keeps }) {
  const r = rate(meta?.fps || 30);
  const { clips: cs } = clips(keeps, r.real);
  const t = frames => tc(frames / r.tb, r.tb);
  const track = meta?.has_video === false ? 'A   ' : 'AA/V';
  const lines = [`TITLE: ${name}`, 'FCM: NON-DROP FRAME', ''];
  cs.forEach((c, i) => {
    lines.push(`${String(i + 1).padStart(3, '0')}  AX       ${track}  C        ${t(c.in)} ${t(c.out)} ${t(c.start)} ${t(c.end)}`);
    lines.push(`* FROM CLIP NAME: ${baseName(mediaPath)}`);
  });
  return lines.join('\n') + '\n';
}

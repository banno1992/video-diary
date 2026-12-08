// Builds an After Effects script (.jsx) that recreates the edit as a comp:
// one footage layer per day (or per photo), zoom keyframes on photos and a
// single date text layer with one Source Text keyframe per day.
// Run it in AE with File > Scripts > Run Script File… and pick the
// "Video Diary" folder downloaded from Google Drive.
import { rangeKeys, diffDays } from './dates.js';
import { viewRect, kenBurnsZoom, overlayText } from './compose.js';

const WEIGHT_NAMES = { 400: 'Regular', 700: 'Bold', 900: 'Black' };

export function postScriptName(font, weight) {
  return `${font.replace(/\s+/g, '')}-${WEIGHT_NAMES[weight] || 'Regular'}`;
}

// AE position/scale for a layer framed by `view` at zoom z (anchor at centre).
function transformFor(w, h, W, H, view, z) {
  const r = viewRect(w, h, W, H, { ...view, zoom: z });
  return {
    scale: +(r.scale * 100).toFixed(4),
    pos: [+(W / 2 - (r.cx - w / 2) * r.scale).toFixed(2), +(H / 2 - (r.cy - h / 2) * r.scale).toFixed(2)],
  };
}

export function buildAeScript(project, from, to) {
  const { settings: s, overlay: o, days, media } = project;
  const W = s.width, H = s.height;
  const keys = rangeKeys(from, diffDays(from, to) + 1).filter(
    (k) => !s.skipEmpty || (days[k] && !days[k].deleted),
  );
  const px = Math.round(o.size * H);
  const entries = keys.map((key, i) => {
    const day = days[key] && !days[key].deleted ? days[key] : null;
    const e = { t: i, text: overlayText(o, key, s.startDate).replace(/\n/g, '\r'), layers: [] };
    if (day?.clip) {
      const m = media[day.clip.mediaId];
      const tf = transformFor(m.width, m.height, W, H, day.clip.view || {}, day.clip.view?.zoom || 1);
      e.layers.push({ file: m.name, start: i, end: i + 1, audio: s.audio && day.clip.audio !== false, k: [[0, tf]] });
    } else if (day?.photos?.length) {
      const n = day.photos.length;
      day.photos.forEach((p, j) => {
        const m = media[p.mediaId];
        const z0 = kenBurnsZoom(p.view, p.motion || 'in', s.kenBurns, 0, n);
        const z1 = kenBurnsZoom(p.view, p.motion || 'in', s.kenBurns, 1, n);
        const seg = 1 / n;
        e.layers.push({
          file: m.name, start: i + j * seg, end: i + (j + 1) * seg, audio: false,
          k: [[0, transformFor(m.width, m.height, W, H, p.view, z0)], [seg, transformFor(m.width, m.height, W, H, p.view, z1)]],
        });
      });
    }
    return e;
  });

  const color = o.color.match(/\w\w/g).map((h) => +(parseInt(h, 16) / 255).toFixed(4));
  const data = {
    name: `Video Diary ${from} to ${to}`,
    W, H, fps: s.fps, duration: keys.length,
    text: {
      visible: o.visible,
      font: postScriptName(o.font, o.weight),
      fontLabel: `${o.font} (${WEIGHT_NAMES[o.weight] || 'Regular'})`,
      size: px,
      color,
      tracking: Math.round((o.letterSpacing || 0) * 1000),
      leading: Math.round(px * (o.lineHeight || 1.15)),
      justify: o.align,
      x: +(o.x * W).toFixed(2),
      y: +(o.y * H).toFixed(2),
      shadow: o.shadow,
      backdrop: !!o.backdrop,
    },
    days: entries,
  };
  data.textsJson = JSON.stringify(entries.map((e) => e.text));

  return `// Video Diary - After Effects builder
// Made by the Video Diary app. In After Effects choose
// File > Scripts > Run Script File... then pick this file, and when asked,
// choose the "Video Diary" folder you downloaded from Google Drive.
// Font: install "${data.text.fontLabel}" from fonts.google.com first.
(function () {
var D = ${JSON.stringify(data)};

var folder = Folder.selectDialog("Choose the 'Video Diary' folder from Google Drive (the one with the 'media' folder inside)");
if (!folder) { return; }
var mediaFolder = new Folder(folder.fsName + "/media");
if (!mediaFolder.exists) { mediaFolder = folder; }

app.beginUndoGroup("Build Video Diary");
var proj = app.project || app.newProject();
var bin = proj.items.addFolder("Video Diary media");
var comp = proj.items.addComp(D.name, D.W, D.H, 1, Math.max(1, D.duration), D.fps);
comp.bgColor = [0, 0, 0];
comp.parentFolder = bin.parentFolder;

var cache = {};
var missing = [];
function footage(name) {
  if (cache[name] !== undefined) { return cache[name]; }
  var f = new File(mediaFolder.fsName + "/" + name);
  if (!f.exists) { missing.push(name); cache[name] = null; return null; }
  var item = proj.importFile(new ImportOptions(f));
  item.parentFolder = bin;
  cache[name] = item;
  return item;
}

var i, j, k, d, L, item, layer, xf, t;
for (i = 0; i < D.days.length; i++) {
  d = D.days[i];
  for (j = 0; j < d.layers.length; j++) {
    L = d.layers[j];
    item = footage(L.file);
    if (!item) { continue; }
    layer = comp.layers.add(item);
    layer.moveToEnd();
    layer.startTime = item.mainSource.isStill ? 0 : L.start;
    layer.inPoint = L.start;
    layer.outPoint = L.end;
    if (layer.hasAudio && !L.audio) { layer.audioEnabled = false; }
    xf = layer.property("ADBE Transform Group");
    if (L.k.length === 1) {
      xf.property("ADBE Scale").setValue([L.k[0][1].scale, L.k[0][1].scale]);
      xf.property("ADBE Position").setValue(L.k[0][1].pos);
    } else {
      for (k = 0; k < L.k.length; k++) {
        t = L.start + L.k[k][0];
        xf.property("ADBE Scale").setValueAtTime(t, [L.k[k][1].scale, L.k[k][1].scale]);
        xf.property("ADBE Position").setValueAtTime(t, L.k[k][1].pos);
      }
    }
  }
}

// ---- Date: one "Date Controls" null drives the date on every day ----
try { proj.expressionEngine = "javascript-1.0"; } catch (eEng) {}
var lines = D.days.length ? D.days[0].text.split("\\r").length : 1;
var baseline = D.text.y - (lines - 1) * D.text.leading / 2 + D.text.size * 0.35;

var ctl = comp.layers.addNull();
ctl.name = "Date Controls";
ctl.label = 9;
var fx = ctl.property("ADBE Effect Parade");
function addCtl(match, name, value) {
  var e = fx.addProperty(match);
  e.name = name;
  e.property(1).setValue(value);
  return e;
}
addCtl("ADBE Checkbox Control", "Show Date", D.text.visible ? 1 : 0);
addCtl("ADBE Checkbox Control", "Pill Backdrop", D.text.backdrop ? 1 : 0);
addCtl("ADBE Slider Control", "Font Size", D.text.size);
addCtl("ADBE Point Control", "Position", [D.text.x, baseline]);
addCtl("ADBE Color Control", "Colour", D.text.color);
addCtl("ADBE Slider Control", "Tracking", D.text.tracking);
addCtl("ADBE Slider Control", "Line Spacing", D.text.leading);
addCtl("ADBE Slider Control", "Shadow Opacity", D.text.shadow ? 55 : 0);

var tl = comp.layers.addText("Date");
tl.name = "Date (set the font in the Character panel)";
var st = tl.property("ADBE Text Properties").property("ADBE Text Document");
var td = st.value;
try { td.font = D.text.font; } catch (eFont) {}
td.fontSize = D.text.size;
td.applyFill = true;
td.fillColor = D.text.color;
td.applyStroke = false;
td.justification = D.text.justify === "left" ? ParagraphJustification.LEFT_JUSTIFY :
  D.text.justify === "right" ? ParagraphJustification.RIGHT_JUSTIFY : ParagraphJustification.CENTER_JUSTIFY;
st.setValue(td);

// The wording for each second lives in this expression; style comes from the controls.
var C = 'thisComp.layer("Date Controls").effect';
st.expression =
  'var c = ' + C + ';\\n' +
  'var days = ' + D.textsJson + ';\\n' +
  'var i = Math.max(0, Math.min(days.length - 1, Math.floor(time + 0.0001)));\\n' +
  'style.setText(days[i])\\n' +
  '  .setFontSize(c("Font Size")("Slider"))\\n' +
  '  .setFillColor(c("Colour")("Color").slice(0, 3))\\n' +
  '  .setTracking(c("Tracking")("Slider"))\\n' +
  '  .setAutoLeading(false)\\n' +
  '  .setLeading(c("Line Spacing")("Slider"));';
var xf2 = tl.property("ADBE Transform Group");
xf2.property("ADBE Position").expression = C + '("Position")("Point");';
xf2.property("ADBE Opacity").expression = C + '("Show Date")("Checkbox") * 100;';
var sh = tl.property("ADBE Effect Parade").addProperty("ADBE Drop Shadow");
sh.property("ADBE Drop Shadow-0003").setValue(180);
sh.property("ADBE Drop Shadow-0004").setValue(Math.round(D.text.size * 0.04));
sh.property("ADBE Drop Shadow-0005").setValue(Math.round(D.text.size * 0.25));
sh.property("ADBE Drop Shadow-0002").expression = 'var c = ' + C + '; c("Pill Backdrop")("Checkbox") ? 0 : c("Shadow Opacity")("Slider") * 2.55;';

// Parametric pill backdrop behind the Date text layer (auto-sizes to text bounds).
var bg = comp.layers.addShape();
bg.name = "Date Pill Backdrop";
bg.moveAfter(tl);
var grp = bg.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
grp.name = "Pill";
var vecs = grp.property("ADBE Vectors Group");
var rect = vecs.addProperty("ADBE Vector Shape - Rect");
rect.property("ADBE Vector Rect Size").expression =
  'var c = ' + C + ';\\n' +
  'var t = thisComp.layer("Date (set the font in the Character panel)");\\n' +
  'var r = t.sourceRectAtTime(time, false);\\n' +
  'var fs = c("Font Size")("Slider");\\n' +
  'r.width > 0 ? [Math.max(r.width, fs) + fs * 1.3, r.height + fs * 0.72] : [0, 0];';
rect.property("ADBE Vector Rect Position").expression =
  'var t = thisComp.layer("Date (set the font in the Character panel)");\\n' +
  'var r = t.sourceRectAtTime(time, false);\\n' +
  '[r.left + r.width / 2, r.top + r.height / 2];';
rect.property("ADBE Vector Rect Roundness").expression = C + '("Font Size")("Slider") * 0.9;';
var bgFill = vecs.addProperty("ADBE Vector Graphic - Fill");
bgFill.property("ADBE Vector Fill Color").setValue([0.102, 0.094, 0.078]);
var bgXf = bg.property("ADBE Transform Group");
bgXf.property("ADBE Position").expression = C + '("Position")("Point");';
bgXf.property("ADBE Opacity").expression = 'var c = ' + C + '; c("Show Date")("Checkbox") * c("Pill Backdrop")("Checkbox") * 54;';

ctl.moveToBeginning();

app.endUndoGroup();

comp.openInViewer();
var msg = "Built " + D.days.length + " days in comp '" + D.name + "'.";
if (missing.length) {
  msg += "\\n\\n" + missing.length + " file(s) were not found in " + mediaFolder.fsName + ":\\n" + missing.slice(0, 10).join("\\n");
}
alert(msg);
})();
`;
}

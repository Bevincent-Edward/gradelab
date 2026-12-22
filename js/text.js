// Text on photos and videos: cinematic title cards and movie subtitles.
//
// The styles recreate three reference reels. Title cards follow a "5
// cinematic fonts" reel (Gloucester MT Extra Condensed, Duera, Bernard MT
// Condensed, Freestyle Script, Vivaldi); those are commercial fonts that can't
// be shipped in a public app, so each style uses the closest open-licence font,
// condensed/emboldened to the reference proportions. Anyone with the original
// font can import it and it replaces the stand-in exactly. Subtitles use
// DejaVu Sans Mono, the face the subtitle reels use, in their two layouts:
// a dark box per dialogue line, and one box behind a quoted block.
//
// Layers are drawn onto a transparent 2D canvas the size of the output, which
// the renderer blends over the graded image, so text is never colour graded
// and lands in photo and video exports at full resolution.

const FONT_FILES = [
  ["BG Caslon", "fonts/LibreCaslonText-Variable.woff2", { weight: "400 700" }],
  ["BG Anton", "fonts/Anton-Regular.woff2", {}],
  ["BG Abril", "fonts/AbrilFatface-Regular.woff2", {}],
  ["BG Kaushan", "fonts/KaushanScript-Regular.woff2", {}],
  ["BG Italianno", "fonts/Italianno-Regular.woff2", {}],
  ["BG Mono", "fonts/DejaVuSansMono.woff2", {}],
  ["BG Inter", "fonts/InterBlack.woff2", {}],
  ["BG Bebas", "fonts/BebasNeue-Regular.woff2", {}],
  ["BG Unbounded", "fonts/UnboundedBlack.woff2", {}],
  ["BG Baskerville", "fonts/BaskervvilleBold.woff2", {}],
  ["BG Bodoni", "fonts/BodoniModaDisplay.woff2", {}],
];

// sizes: per line, as a fraction of the frame's shorter side (the last entry
// repeats); lh: line advance in ems; scaleX: horizontal condensing;
// embolden: extra stroke in ems; offsets: per-line horizontal nudge.
export const TEXT_STYLES = [
  { id: "glou", name: "Gloucester", ref: "Gloucester MT Extra Condensed", sample: "font\nCinematic",
    family: "BG Caslon", weight: 700, sizes: [0.17], scaleX: 0.55, lh: 0.8, align: "center", embolden: 0.012 },
  { id: "duera", name: "Duera", ref: "Duera", sample: "Font\nCinematic",
    family: "BG Anton", sizes: [0.135, 0.15], lh: 0.92, align: "left" },
  { id: "bernard", name: "Bernard", ref: "Bernard MT Condensed", sample: "Cinematic\nFONT",
    family: "BG Abril", sizes: [0.115, 0.235], scaleX: 0.62, lh: 0.84, align: "center", embolden: 0.035 },
  { id: "freestyle", name: "Freestyle", ref: "Freestyle Script", sample: "Font\nCinematic",
    family: "BG Kaushan", sizes: [0.115], lh: 0.82, align: "center", offsets: [0.05, 0] },
  { id: "duera-bold", name: "Duera Bold", ref: "Duera", sample: "Cinematic\nFONT",
    family: "BG Anton", sizes: [0.11, 0.27], lh: 0.84, align: "center" },
  { id: "vivaldi", name: "Vivaldi", ref: "Vivaldi", sample: "Cinematic\nfont",
    family: "BG Italianno", sizes: [0.16], lh: 0.62, align: "center", offsets: [0, 0.05] },
  { id: "subtitle", name: "Subtitles", ref: "Movie subtitles", sample: "- do you think things would change?\n- things always change",
    family: "BG Mono", sizes: [0.028], lh: 2.05, align: "center", track: 0.09, box: "line", boxColor: "rgba(0,0,0,0.55)", y: 0.86, plain: true },
  { id: "quote", name: "Movie quote", ref: "Movie subtitles", sample: '- "Where to now?"\n- "I have no idea."',
    family: "BG Mono", sizes: [0.027], lh: 1.4, align: "center", track: 0.12, box: "block", boxColor: "rgba(0,0,0,0.45)", y: 0.85, plain: true },
  // "5 fonts that make night clips feel cinematic": warm cream titles with
  // tight, overlapping lines. Inter Black and Bebas Neue are the reel's own
  // fonts; Baskervville is an open Baskerville; Akira Expanded and Portia are
  // personal-use/commercial, so Unbounded Black (widened) and Bodoni Moda
  // (condensed) stand in.
  { id: "inter", name: "Inter Black", ref: "Inter Black", sample: "Cinematic\nFont",
    family: "BG Inter", sizes: [0.15], lh: 0.84, align: "center", color: "#f3e9d2", night: true },
  { id: "bebas", name: "Bebas", ref: "Bebas Neue", sample: "CINEMATIC\nFONT",
    family: "BG Bebas", sizes: [0.2], lh: 0.8, align: "center", color: "#f3e9d2", night: true },
  { id: "akira", name: "Akira", ref: "Akira Expanded Bold", sample: "CINEMATIC\nFONT",
    family: "BG Unbounded", sizes: [0.13], scaleX: 1.1, lh: 0.74, align: "center", color: "#f3e9d2", night: true },
  { id: "baskerville", name: "Baskerville", ref: "Baskerville SemiBold", sample: "Cinematic\nFont",
    family: "BG Baskerville", sizes: [0.225], lh: 0.78, align: "center", color: "#f3e9d2", night: true },
  { id: "portia", name: "Portia", ref: "Portia", sample: "CINEMATIC\nFONT",
    family: "BG Bodoni", sizes: [0.275], scaleX: 0.3, lh: 0.74, align: "center", color: "#f3e9d2", night: true, embolden: 0.01 },
];
export const styleById = (id) => TEXT_STYLES.find((s) => s.id === id) ?? TEXT_STYLES[0];

// Text colours: classic film whites first, then aesthetic tones and pastels.
export const TEXT_COLORS = [
  ["#ffffff", "White"], ["#fff4e0", "Warm white"], ["#f3e9d2", "Cream"], ["#ffe45c", "Subtitle yellow"], ["#16180f", "Ink"],
  ["#f2c14e", "Film gold"], ["#e3b448", "Mustard"], ["#d98b6a", "Terracotta"], ["#c96f53", "Rust"], ["#d8a7a7", "Dusty rose"],
  ["#7a2e3a", "Burgundy"], ["#a8c25e", "Matcha"], ["#b7c9a8", "Sage"], ["#2f6f73", "Deep teal"], ["#3e4a6b", "Midnight"],
  ["#f8c8dc", "Blush"], ["#ffd8b1", "Peach"], ["#fff1a8", "Butter"], ["#bdf0d6", "Mint"], ["#bfe3ff", "Sky"],
  ["#d9c8ff", "Lavender"], ["#f4c7f0", "Lilac"], ["#c8e6c9", "Pistachio"], ["#ffcfc4", "Coral"],
];

let fontsReady = null;
export function loadTextFonts() {
  fontsReady ??= Promise.allSettled(FONT_FILES.map(async ([family, url, desc]) => {
    const face = new FontFace(family, `url(${url})`, desc);
    await face.load();
    document.fonts.add(face);
  }));
  return fontsReady;
}

/** Registers a font file the user imported; returns its family name. */
export async function registerUserFont(name, data) {
  const family = `User ${name}`;
  const face = new FontFace(family, data);
  await face.load();
  document.fonts.add(face);
  return family;
}

/** Text width including letter tracking (canvas letterSpacing isn't everywhere yet). */
function measure(ctx, text, px, track) {
  return ctx.measureText(text).width + (track ? track * px * Math.max(0, text.length - 1) : 0);
}
function fillTracked(ctx, text, x, y, px, track, stroke) {
  if (!track) { if (stroke) ctx.strokeText(text, x, y); ctx.fillText(text, x, y); return; }
  for (const ch of text) {
    if (stroke) ctx.strokeText(ch, x, y);
    ctx.fillText(ch, x, y);
    x += ctx.measureText(ch).width + track * px;
  }
}

/**
 * Draws text layers onto ctx (a W×H canvas) and returns each layer's box in
 * output pixels (unrotated, with centre and angle), for editing on the stage.
 * layer: { style, text, x, y, scale, rot?, font?, color? }
 */
export function drawTextLayers(ctx, W, H, layers) {
  ctx.clearRect(0, 0, W, H);
  const boxes = [];
  const S = Math.min(W, H);
  for (const layer of layers) {
    const st = styleById(layer.style);
    const lines = (layer.text || " ").split("\n");
    // An imported (exact) font replaces the stand-in, so it isn't condensed or thickened.
    const family = layer.font || st.family;
    const exact = !!layer.font;
    const sx = exact ? 1 : st.scaleX ?? 1;
    const embolden = exact ? 0 : st.embolden ?? 0;
    const track = st.track ?? 0;
    const metrics = lines.map((line, i) => {
      const px = st.sizes[Math.min(i, st.sizes.length - 1)] * S * (layer.scale ?? 1);
      ctx.font = `${st.weight ?? 400} ${px}px "${family}"`;
      const m = ctx.measureText("Hg");
      return { line, px, w: measure(ctx, line, px, track) * sx, asc: m.actualBoundingBoxAscent || px * 0.75, desc: m.actualBoundingBoxDescent || px * 0.22 };
    });
    // vertical layout: each line advances by lh ems of its own size
    let y = 0;
    const placed = metrics.map((m, i) => {
      if (i > 0) y += m.px * st.lh;
      return { ...m, base: y };
    });
    const top = placed[0].base - placed[0].asc;
    const bottom = placed[placed.length - 1].base + placed[placed.length - 1].desc;
    const blockW = Math.max(...placed.map((p) => p.w));
    const cx = (layer.x ?? 0.5) * W, cy = (layer.y ?? st.y ?? 0.5) * H;
    const ox = cx - blockW / 2, oy = cy - (top + bottom) / 2;
    const lineX = (p, i) => {
      const nudge = (st.offsets?.[i] ?? 0) * S * (layer.scale ?? 1);
      return (st.align === "left" ? ox : ox + (blockW - p.w) / 2) + nudge;
    };

    ctx.save();
    ctx.textBaseline = "alphabetic";
    if (layer.rot) {
      // rotate the whole block about its centre
      ctx.translate(cx, cy);
      ctx.rotate(layer.rot);
      ctx.translate(-cx, -cy);
    }
    // subtitle boxes
    if (st.box) {
      ctx.fillStyle = st.boxColor;
      const padX = (p) => p.px * 0.75, padY = (p) => p.px * 0.42;
      if (st.box === "line") {
        placed.forEach((p, i) => {
          const x = lineX(p, i);
          ctx.fillRect(x - padX(p), oy + p.base - p.asc - padY(p), p.w + 2 * padX(p), p.asc + p.desc + 2 * padY(p));
        });
      } else {
        const p0 = placed[0];
        ctx.fillRect(ox - padX(p0), oy + top - padY(p0), blockW + 2 * padX(p0), bottom - top + 2 * padY(p0));
      }
    }
    ctx.fillStyle = layer.color || "#ffffff";
    ctx.strokeStyle = layer.color || "#ffffff";
    ctx.lineJoin = "round";
    if (!st.plain) {
      ctx.shadowColor = "rgba(0,0,0,0.28)";
      ctx.shadowBlur = S * 0.012 * (layer.scale ?? 1);
      ctx.shadowOffsetY = S * 0.002;
    }
    placed.forEach((p, i) => {
      ctx.font = `${st.weight ?? 400} ${p.px}px "${family}"`;
      ctx.lineWidth = embolden * p.px;
      ctx.save();
      ctx.translate(lineX(p, i), oy + p.base);
      ctx.scale(sx, 1);
      fillTracked(ctx, p.line, 0, 0, p.px, track, embolden > 0);
      ctx.restore();
    });
    ctx.restore();
    // box in output pixels, before rotation, with its centre and angle
    const pad = S * 0.02;
    boxes.push({ x0: ox - pad, y0: oy + top - pad, x1: ox + blockW + pad, y1: oy + bottom + pad, cx, cy, rot: layer.rot || 0, W, H });
  }
  return boxes;
}

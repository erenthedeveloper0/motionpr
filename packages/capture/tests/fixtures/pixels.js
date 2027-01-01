// A scene drawn by hand: nothing here is an animation the browser knows of. The query says what
// moves (`scene`), what draws it (`by`), how far, how long and with what easing.
const query = new URLSearchParams(location.search);
const option = (name, or) => query.get(name) ?? or;
const by = option("by", "2d");
const scene = option("scene", "slide");
const duration = Number(option("duration", 400));
const distance = Number(option("distance", 300));
const angle = (Number(option("angle", 0)) * Math.PI) / 180;
const W = 800;
const H = 450;

const EASINGS = {
  linear: (t) => t,
  "ease-out": (t) => 1 - (1 - t) ** 3,
  "ease-in": (t) => t ** 3,
  "ease-in-out": (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2),
};
const ease = EASINGS[option("easing", "ease-in-out")];

/** What the scene shows at progress `p`, as rectangles { x, y, w, h, r, c } (centre, colour). */
function shapes(p) {
  const at = { x: 120 + Math.cos(angle) * distance * p, y: 200 + Math.sin(angle) * distance * p };
  switch (scene) {
    case "slide":
      return [{ ...at, w: 90, h: 90, r: 0, c: [0.95, 0.6, 0.2] }];
    case "small":
      return [{ ...at, w: 14, h: 14, r: 0, c: [1, 1, 1] }];
    case "rotate":
      return [
        { x: 400, y: 225, w: 200, h: 120, r: (distance / 180) * Math.PI * p, c: [0.3, 0.8, 0.9] },
        {
          x: 400 + 50 * Math.cos((distance / 180) * Math.PI * p),
          y: 225 + 50 * Math.sin((distance / 180) * Math.PI * p),
          w: 30,
          h: 30,
          r: 0,
          c: [0.1, 0.1, 0.4],
        },
      ];
    case "zoom":
      return [{ x: 400, y: 225, w: 100 + 200 * p, h: 80 + 160 * p, r: 0, c: [0.9, 0.3, 0.4] }];
    case "fade":
      return [{ x: 400, y: 225, w: 220, h: 160, r: 0, c: [0.15 + 0.8 * p, 0.2 + 0.7 * p, 0.2] }];
    default:
      return [];
  }
}

const BACKGROUND = [0.07, 0.09, 0.16];
const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(" ")})`;

function painter2d(canvas) {
  const g = canvas.getContext("2d");
  return (p) => {
    g.fillStyle = css(BACKGROUND);
    g.fillRect(0, 0, canvas.width, canvas.height);
    for (const s of shapes(p)) {
      g.save();
      g.scale(canvas.width / W, canvas.height / H);
      g.translate(s.x, s.y);
      g.rotate(s.r);
      g.fillStyle = css(s.c);
      g.fillRect(-s.w / 2, -s.h / 2, s.w, s.h);
      g.restore();
    }
  };
}

function painterGl(canvas, type) {
  const gl = canvas.getContext(type, { antialias: true });
  if (!gl) throw new Error(`no ${type}`);
  const shader = (kind, source) => {
    const s = gl.createShader(kind);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram();
  gl.attachShader(
    program,
    shader(gl.VERTEX_SHADER, "attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }"),
  );
  gl.attachShader(
    program,
    shader(
      gl.FRAGMENT_SHADER,
      "precision mediump float; uniform vec3 c; void main() { gl_FragColor = vec4(c, 1.); }",
    ),
  );
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(program, 0, "a");
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const colour = gl.getUniformLocation(program, "c");
  return (p) => {
    gl.clearColor(...BACKGROUND, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const s of shapes(p)) {
      const corner = (sx, sy) => {
        const x = (sx * s.w) / 2;
        const y = (sy * s.h) / 2;
        return [
          ((s.x + x * Math.cos(s.r) - y * Math.sin(s.r)) / W) * 2 - 1,
          1 - ((s.y + x * Math.sin(s.r) + y * Math.cos(s.r)) / H) * 2,
        ];
      };
      const quad = [corner(-1, -1), corner(1, -1), corner(-1, 1), corner(1, 1)].flat();
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(quad), gl.STREAM_DRAW);
      gl.uniform3f(colour, ...s.c);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  };
}

function newCanvas(id) {
  const canvas = document.createElement("canvas");
  canvas.width = Number(option("bitmap", W));
  canvas.height = Math.round((canvas.width * H) / W);
  canvas.dataset.testid = id;
  return canvas;
}

const canvas = newCanvas("scene");

/** Draws in a worker, through the canvas's OffscreenCanvas; the page only says what. */
function painterOffscreen(target) {
  const source = `
    let g;
    onmessage = ({ data }) => {
      if (data.canvas) return void (g = data.canvas.getContext("2d"));
      g.fillStyle = data.background;
      g.fillRect(0, 0, ${W}, ${H});
      for (const s of data.shapes) {
        g.fillStyle = s.fill;
        g.fillRect(s.x - s.w / 2, s.y - s.h / 2, s.w, s.h);
      }
    };`;
  const worker = new Worker(URL.createObjectURL(new Blob([source])));
  const offscreen = target.transferControlToOffscreen();
  worker.postMessage({ canvas: offscreen }, [offscreen]);
  return (p) =>
    worker.postMessage({
      background: css(BACKGROUND),
      shapes: shapes(p).map((s) => ({ ...s, fill: css(s.c) })),
    });
}

const paint = by.startsWith("webgl")
  ? painterGl(canvas, by)
  : by === "offscreen"
    ? painterOffscreen(canvas)
    : painter2d(canvas);
let host = document.body;
if (query.has("shadow")) {
  const widget = document.createElement("div");
  widget.dataset.testid = "widget";
  document.body.append(widget);
  host = widget.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `canvas { position: absolute; top: 60px; left: 20px; width: 800px; height: 450px }`;
  host.append(style);
}

const film = document.createElement("video");
if (by === "video") {
  // 1.2 s, 320×180: a square slides 200 px to the right between 0.1 s and 1.1 s.
  film.dataset.testid = "film";
  film.muted = true;
  film.playsInline = true;
  film.playbackRate = film.defaultPlaybackRate = Number(option("rate", 1));
  host.append(film);
  // A film the browser gives up on says so in the capture's diagnostics.
  film.addEventListener("error", () =>
    reportError(new Error(`film: ${film.error.code} ${film.error.message}`)),
  );
  // With `late`, the film is fetched when it is to play, and takes that many milliseconds.
  if (!query.has("late")) {
    film.src = "film.webm";
    await new Promise((done) => film.addEventListener("loadeddata", done, { once: true }));
  }
} else host.append(canvas);

/** Plays the scene once, drawing only while it moves (as an on-demand renderer does). */
function play(length = duration) {
  const start = performance.now();
  const frame = (now) => {
    const t = Math.min(1, Math.max(0, now - start) / length);
    paint(ease(t));
    if (t < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// More canvases than MotionPR records at once, all visible.
for (let i = 0; i < Number(option("more", 0)); i++) {
  const extra = newCanvas(`extra-${i}`);
  extra.style.cssText = `top: 560px; left: ${100 + i * 60}px; width: 50px; height: 28px`;
  painter2d(extra)(0);
  document.body.append(extra);
}

requestAnimationFrame(() => paint(0));
if (query.has("loop")) {
  const frame = (now) => {
    paint((Math.sin((now / duration) * Math.PI * 2) + 1) / 2);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
if (query.has("foreign")) {
  // A picture from another origin without CORS: the canvas may be shown, not read.
  const image = new Image();
  image.src = query.get("foreign");
  await image.decode();
  canvas.getContext("2d").drawImage(image, 0, 0);
}
document.querySelector("[data-testid=go]").addEventListener("click", () => {
  if (by === "video") {
    if (query.has("late")) film.src = `${option("src", "film.webm")}?delay=${query.get("late")}`;
    film.play().catch(() => {});
  } else if (!query.has("loop") && !query.has("still")) play();
  if (query.has("box")) document.querySelector(".box").classList.add("on");
});
document.documentElement.dataset.ready = "";

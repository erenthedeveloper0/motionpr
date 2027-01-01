// A Lottie made by hand, as After Effects would export it: a square that goes from the left to the
// right of a 400×120 picture, eased, and fades into another colour on the way.
window.scene = function scene({ frames = 30, rate = 30, distance = 300, name = "check" } = {}) {
  const ease = { i: { x: [0.2], y: [1] }, o: { x: [0.4], y: [0] } };
  return {
    v: "5.13.0",
    fr: rate,
    ip: 0,
    op: frames,
    w: 400,
    h: 120,
    nm: name,
    ddd: 0,
    assets: [],
    markers: [
      { tm: 0, cm: "in", dr: Math.round(frames / 3) },
      { tm: Math.round(frames / 3), cm: "out", dr: frames - Math.round(frames / 3) },
    ],
    layers: [
      {
        ddd: 0,
        ind: 1,
        ty: 4,
        nm: "square",
        sr: 1,
        ks: {
          o: { a: 0, k: 100 },
          r: { a: 0, k: 0 },
          p: {
            a: 1,
            k: [
              { ...ease, t: 0, s: [50, 60, 0], to: [0, 0, 0], ti: [0, 0, 0] },
              { t: frames - 1, s: [50 + distance, 60, 0] },
            ],
          },
          a: { a: 0, k: [0, 0, 0] },
          s: { a: 0, k: [100, 100, 100] },
        },
        ao: 0,
        shapes: [
          {
            ty: "gr",
            nm: "group",
            it: [
              {
                ty: "rc",
                d: 1,
                s: { a: 0, k: [60, 60] },
                p: { a: 0, k: [0, 0] },
                r: { a: 0, k: 6 },
              },
              { ty: "fl", c: { a: 0, k: [0.9, 0.3, 0.2, 1] }, o: { a: 0, k: 100 }, r: 1 },
              {
                ty: "tr",
                p: { a: 0, k: [0, 0] },
                a: { a: 0, k: [0, 0] },
                s: { a: 0, k: [100, 100] },
                r: { a: 0, k: 0 },
                o: { a: 0, k: 100 },
                sk: { a: 0, k: 0 },
                sa: { a: 0, k: 0 },
              },
            ],
          },
        ],
        ip: 0,
        op: frames,
        st: 0,
        bm: 0,
      },
    ],
  };
};

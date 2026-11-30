/**
 * Fernhollow night valley — a lightweight canvas field of drifting flowers.
 * Original design inspiration only; no assets or engine from design.md are used.
 */
(() => {
  const canvas = document.getElementById("valley");
  if (!canvas) return;

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const palette = ["#f5efe2", "#a8dc9f", "#e7d8a6", "#c9e8c4"];
  const PETALS = 6;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let flowers = [];
  let motes = [];
  let frame = 0;
  let lastTime = 0;
  let running = false;

  const pointer = { x: -9999, y: -9999, active: false };

  function rgba(hex, alpha) {
    const value = hex.replace("#", "");
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  /** Pre-render a soft flower sprite so the animation only does drawImage. */
  function makeFlowerSprite(color) {
    const size = 160;
    const sprite = document.createElement("canvas");
    sprite.width = size;
    sprite.height = size;
    const g = sprite.getContext("2d");
    if (!g) return sprite;
    const mid = size / 2;

    const halo = g.createRadialGradient(mid, mid, 0, mid, mid, mid);
    halo.addColorStop(0, rgba(color, 0.28));
    halo.addColorStop(0.3, rgba(color, 0.1));
    halo.addColorStop(1, rgba(color, 0));
    g.fillStyle = halo;
    g.fillRect(0, 0, size, size);

    g.translate(mid, mid);
    for (let i = 0; i < PETALS; i += 1) {
      g.save();
      g.rotate((i / PETALS) * Math.PI * 2);
      const petal = g.createRadialGradient(0, -23, 0, 0, -23, 26);
      petal.addColorStop(0, rgba(color, 0.75));
      petal.addColorStop(0.55, rgba(color, 0.28));
      petal.addColorStop(1, rgba(color, 0));
      g.fillStyle = petal;
      g.beginPath();
      g.ellipse(0, -23, 15, 25, 0, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }

    const heart = g.createRadialGradient(0, 0, 0, 0, 0, 14);
    heart.addColorStop(0, "rgba(255,255,250,0.95)");
    heart.addColorStop(0.35, rgba(color, 0.8));
    heart.addColorStop(1, rgba(color, 0));
    g.fillStyle = heart;
    g.beginPath();
    g.arc(0, 0, 14, 0, Math.PI * 2);
    g.fill();
    return sprite;
  }

  const sprites = palette.map(makeFlowerSprite);

  function randomPoint() {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.sqrt(Math.random());
    return {
      nx: Math.cos(angle) * radius,
      ny: Math.sin(angle) * radius * 0.75,
    };
  }

  function newFlower(initial = false) {
    const point = randomPoint();
    return {
      ...point,
      z: initial ? 0.15 + Math.random() * 0.85 : 1,
      speed: 0.035 + Math.random() * 0.055,
      size: 16 + Math.random() * 22,
      sprite: sprites[Math.floor(Math.random() * sprites.length)],
      phase: Math.random() * Math.PI * 2,
      swirl: (Math.random() - 0.5) * 0.035,
    };
  }

  function newMote() {
    return {
      x: Math.random(),
      y: Math.random(),
      r: 0.4 + Math.random() * 1.2,
      alpha: 0.08 + Math.random() * 0.25,
      speed: 0.00003 + Math.random() * 0.00008,
      phase: Math.random() * Math.PI * 2,
    };
  }

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.max(38, Math.min(130, Math.round((width * height) / 14000)));
    if (!flowers.length) {
      flowers = Array.from({ length: count }, () => newFlower(true));
      motes = Array.from({ length: 90 }, newMote);
    } else if (flowers.length < count) {
      while (flowers.length < count) flowers.push(newFlower(true));
    } else {
      flowers.length = count;
    }
    draw(0);
  }

  function draw(dt) {
    const cx = width / 2;
    const cy = height / 2;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, width, height);

    // Slow background motes for depth.
    for (const mote of motes) {
      if (!reducedMotion.matches) mote.y -= mote.speed * dt * 16;
      if (mote.y < -0.02) mote.y = 1.02;
      const twinkle = reducedMotion.matches
        ? 1
        : 0.65 + 0.35 * Math.sin(frame * 0.008 + mote.phase);
      ctx.fillStyle = `rgba(245,239,226,${mote.alpha * twinkle})`;
      ctx.beginPath();
      ctx.arc(mote.x * width, mote.y * height, mote.r, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const flower of flowers) {
      if (!reducedMotion.matches && dt > 0) {
        flower.z -= flower.speed * (dt / 16.67) * 0.08;
        flower.nx += Math.sin(frame * 0.003 + flower.phase) * 0.00035;
        flower.ny += flower.swirl * 0.004;
        if (flower.z <= 0.04 || Math.abs(flower.nx) > 1.6 || Math.abs(flower.ny) > 1.6) {
          Object.assign(flower, newFlower());
        }
      }

      const perspective = 1 / (flower.z + 0.24);
      let x = cx + flower.nx * width * 0.42 * perspective;
      let y = cy + flower.ny * height * 0.46 * perspective;

      if (pointer.active) {
        const dx = x - pointer.x;
        const dy = y - pointer.y;
        const distance = Math.hypot(dx, dy) || 1;
        const radius = 190;
        if (distance < radius) {
          const push = (1 - distance / radius) * 34;
          x += (dx / distance) * push;
          y += (dy / distance) * push;
        }
      }

      const scale = (flower.size / 160) * perspective * 0.85;
      const farFade = Math.min(1, (1 - flower.z) * 2.2);
      const nearFade = Math.min(1, flower.z * 12);
      const twinkle = reducedMotion.matches
        ? 1
        : 0.82 + 0.18 * Math.sin(frame * 0.02 + flower.phase);
      const glow = pointer.active && Math.hypot(x - pointer.x, y - pointer.y) < 190 ? 1.25 : 1;
      const alpha = Math.max(0, Math.min(1, farFade * nearFade * twinkle * 0.75 * glow));
      if (alpha <= 0.01 || x < -180 || x > width + 180 || y < -180 || y > height + 180) continue;

      const size = 160 * scale;
      ctx.globalAlpha = alpha;
      ctx.drawImage(flower.sprite, x - size / 2, y - size / 2, size, size);
      ctx.globalAlpha = 1;
    }
  }

  function tick(time) {
    if (!running) return;
    const dt = lastTime ? Math.min(time - lastTime, 60) : 16.67;
    lastTime = time;
    frame += dt / 16.67;
    draw(dt);
    requestAnimationFrame(tick);
  }

  function start() {
    if (running || reducedMotion.matches || document.hidden) return;
    running = true;
    lastTime = 0;
    requestAnimationFrame(tick);
  }

  function stop() {
    running = false;
  }

  window.addEventListener("resize", () => {
    resize();
    if (reducedMotion.matches) draw(0);
  });
  window.addEventListener("pointermove", (event) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
  });
  window.addEventListener("pointerleave", () => {
    pointer.active = false;
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
    else start();
  });
  reducedMotion.addEventListener?.("change", () => {
    if (reducedMotion.matches) {
      stop();
      draw(0);
    } else {
      start();
    }
  });

  resize();
  start();
})();

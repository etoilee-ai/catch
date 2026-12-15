export function setupStarfield(reducedMotion: boolean): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#stars")!;
  const context = canvas.getContext("2d");
  if (!context) return;
  const ctx = context;
  let width = 0;
  let height = 0;
  let frame: number | undefined;
  let particles: { x: number; y: number; radius: number; alpha: number; phase: number }[] = [];
  let visible = false;
  const random = (seed: number) => {
    const value = Math.sin(seed * 127.1) * 43758.5453123;
    return value - Math.floor(value);
  };
  function draw(time: number) {
    ctx.clearRect(0, 0, width, height);
    for (const p of particles) {
      const fade = Math.min(1, Math.abs((p.x - width / 2) / width) * 2 + (p.y / height) * 0.4);
      const opacity = p.alpha * fade * (0.8 + Math.sin(time * 0.00035 + p.phase) * 0.2);
      ctx.fillStyle = `rgba(179,186,158,${opacity})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  function animate(time: number) {
    draw(time);
    frame = requestAnimationFrame(animate);
  }
  function updateAnimation() {
    if (!reducedMotion && visible && !document.hidden && frame === undefined)
      frame = requestAnimationFrame(animate);
    else if ((!visible || document.hidden) && frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  }
  new ResizeObserver(() => {
    const scale = Math.min(devicePixelRatio || 1, 2);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = width * scale;
    canvas.height = height * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    particles = Array.from({ length: Math.min(1100, Math.round((width * height) / 1000)) }, (_, i) => ({
      x: random(i + 1) * width,
      y: random(i + 3000) * height,
      radius: 0.35 + random(i + 9000) * 0.75,
      alpha: 0.06 + random(i + 4000) * 0.32,
      phase: random(i + 7000) * Math.PI * 2,
    }));
    draw(0);
  }).observe(canvas);
  new IntersectionObserver((entries) => {
    visible = entries[0].isIntersecting;
    updateAnimation();
  }).observe(canvas);
  document.addEventListener("visibilitychange", updateAnimation);
}

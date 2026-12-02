import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const frames = [
  ['PrismPop Studio', 'Demo nội bộ với dữ liệu giả lập', 'p3-accounts-desktop.png'],
  ['Xem bản dựng', 'Video fixture 30 giây trong thư viện Studio', 'p8-demo-video.png'],
  ['Duyệt và lên lịch', 'Bài đã được duyệt và có giờ đăng trong hàng đợi mock', 'p4-queue-desktop.png'],
  ['Thống kê và CSV', 'Snapshot theo tài khoản và nút xuất CSV', 'p8-demo-stats.png'],
];
const slides = await Promise.all(frames.map(async ([title, description, path]) => ({
  title, description, png: (await readFile(new URL(`../out/${path}`, import.meta.url))).toString('base64'),
})));
const executablePath = process.env.PRISMPOP_CHROMIUM;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  const page = await browser.newPage();
  const movie = await page.evaluate(async (slides) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 900;
    const ctx = canvas.getContext('2d');
    const images = await Promise.all(slides.map(({ png }) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = 'data:image/png;base64,' + png;
    })));
    const mimeType = ['video/mp4', 'video/webm;codecs=vp8'].find((candidate) => MediaRecorder.isTypeSupported(candidate));
    if (!mimeType) throw new Error('Chrome does not support MP4 or WebM recording.');
    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_500_000 });
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    const completed = new Promise((resolve) => { recorder.onstop = resolve; });
    function draw(index) {
      const { title, description } = slides[index];
      const image = images[index];
      ctx.fillStyle = '#0c131b';
      ctx.fillRect(0, 0, 1280, 900);
      ctx.fillStyle = '#a8f0d7';
      ctx.font = 'bold 42px system-ui';
      ctx.fillText(title, 36, 62);
      ctx.fillStyle = '#ecf2f6';
      ctx.font = '23px system-ui';
      ctx.fillText(description, 36, 103);
      const ratio = Math.min(1208 / image.width, 736 / image.height);
      ctx.drawImage(image, (1280 - image.width * ratio) / 2, 130, image.width * ratio, image.height * ratio);
      ctx.fillStyle = '#a8f0d7';
      ctx.font = '15px system-ui';
      ctx.fillText('PRISMPOP · CHẾ ĐỘ GIẢ LẬP', 36, 876);
    }
    draw(0);
    recorder.start();
    const start = performance.now();
    await new Promise((resolve) => {
      function render() {
        const frame = Math.floor((performance.now() - start) / 4500);
        if (frame >= slides.length) resolve(undefined);
        else { draw(frame); requestAnimationFrame(render); }
      }
      requestAnimationFrame(render);
    });
    recorder.stop();
    await completed;
    stream.getTracks().forEach((track) => track.stop());
    const blob = new Blob(chunks, { type: mimeType });
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { mimeType, base64: data.split(',')[1], size: blob.size };
  }, slides);
  if (!movie.size) throw new Error('Chrome generated an empty recording.');
  const name = movie.mimeType === 'video/mp4' ? 'p8-demo-mock.mp4' : 'p8-demo-mock.webm';
  await writeFile(new URL(`../out/${name}`, import.meta.url), Buffer.from(movie.base64, 'base64'));
  console.log(`Created out/${name}`);
} finally { await browser.close(); }

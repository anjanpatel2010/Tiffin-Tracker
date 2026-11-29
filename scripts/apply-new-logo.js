const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

// Shared SVG definitions and artwork for Option 1C (Aligned Emerald Dabba + Gold ₹ Tag)
const sharedDefs = `
    <linearGradient id="steelGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="100%" stop-color="#dbe7f3"/>
    </linearGradient>

    <linearGradient id="emeraldGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#34d399"/>
      <stop offset="55%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#059669"/>
    </linearGradient>

    <linearGradient id="claspGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#cbd5e1"/>
      <stop offset="100%" stop-color="#64748b"/>
    </linearGradient>

    <linearGradient id="goldTagGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fde68a"/>
      <stop offset="45%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#d97706"/>
    </linearGradient>

    <radialGradient id="emeraldGlow" cx="44%" cy="52%" r="44%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#10b981" stop-opacity="0"/>
    </radialGradient>

    <radialGradient id="goldGlow" cx="74%" cy="56%" r="32%">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>`;

const dabbaArtwork = `
  <!-- Ambient Glows -->
  <circle cx="218" cy="264" r="195" fill="url(#emeraldGlow)"/>
  <circle cx="378" cy="296" r="150" fill="url(#goldGlow)"/>

  <!-- Optically Centered Group (bounds x: 74..438, y: 108..398, center ~256,253) -->
  <g transform="translate(4, 14)">
    <!-- Top Carry Handle (centered on dabba cx=206) -->
    <path d="M 158 148 C 158 90, 254 90, 254 148"
          fill="none"
          stroke="url(#steelGrad)"
          stroke-width="20"
          stroke-linecap="round"/>

    <!-- Three Equal-Width Tiers (Breakfast, Lunch, Dinner) -->
    <rect x="104" y="156" width="204" height="64" rx="21" fill="url(#steelGrad)"/>
    <line x1="128" y1="165" x2="284" y2="165" stroke="rgba(255,255,255,0.65)" stroke-width="2.5" stroke-linecap="round"/>

    <rect x="104" y="238" width="204" height="64" rx="21" fill="url(#emeraldGrad)"/>
    <line x1="128" y1="247" x2="284" y2="247" stroke="rgba(255,255,255,0.45)" stroke-width="2.5" stroke-linecap="round"/>

    <rect x="104" y="320" width="204" height="64" rx="21" fill="url(#steelGrad)"/>
    <line x1="128" y1="329" x2="284" y2="329" stroke="rgba(255,255,255,0.55)" stroke-width="2.5" stroke-linecap="round"/>

    <!-- Brushed Steel Side Clasps (both left & right visible) -->
    <path d="M 94 188 L 78 188 L 78 352 L 94 352"
          fill="none"
          stroke="url(#claspGrad)"
          stroke-width="16"
          stroke-linecap="round"
          stroke-linejoin="round"/>
    <path d="M 318 188 L 334 188 L 334 352 L 318 352"
          fill="none"
          stroke="url(#claspGrad)"
          stroke-width="16"
          stroke-linecap="round"
          stroke-linejoin="round"/>

    <!-- Attached Gold ₹ Price Tag hanging from top-right clasp -->
    <g transform="translate(376, 198) rotate(9)">
      <path d="M -25 0 L 25 0 L 52 32 L 52 170 A 18 18 0 0 1 34 188 L -34 188 A 18 18 0 0 1 -52 170 L -52 32 Z"
            fill="url(#goldTagGrad)"
            stroke="#070d14"
            stroke-width="13"
            stroke-linejoin="round"/>
      <circle cx="0" cy="28" r="10.5" fill="#070d14"/>
      <path d="M -23 73 L 24 73 M -23 98 L 20 98 M -9 73 C 16 73, 16 119, -18 121 L 20 156"
            fill="none"
            stroke="#05080c"
            stroke-width="14"
            stroke-linecap="round"
            stroke-linejoin="round"/>
    </g>

    <!-- Steel Ring connecting right clasp elbow directly into tag eyelet -->
    <path d="M 334 188 C 357 186, 372 199, 371 224"
          fill="none"
          stroke="#cbd5e1"
          stroke-width="8"
          stroke-linecap="round"/>
  </g>`;

// 1. Concept 1C Full SVG
const svgFull = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0c151f"/>
      <stop offset="55%" stop-color="#070d14"/>
      <stop offset="100%" stop-color="#05080c"/>
    </linearGradient>
    ${sharedDefs}
  </defs>

  <!-- App Icon Squircle Background -->
  <rect x="0" y="0" width="512" height="512" rx="114" fill="url(#bgGrad)"/>
  <rect x="1.5" y="1.5" width="509" height="509" rx="112.5" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="3"/>

  ${dabbaArtwork}
</svg>`;

// 2. Adaptive Foreground SVG (Transparent background, scaled into 66% Android safe zone)
const svgForeground = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    ${sharedDefs}
  </defs>

  <g transform="translate(256, 256) scale(0.84) translate(-256, -256)">
    ${dabbaArtwork}
  </g>
</svg>`;

// Circular Mask for ic_launcher_round
const circleMaskSvg = (size) => Buffer.from(`
<svg width="${size}" height="${size}">
  <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#000" />
</svg>
`);

async function generateAll() {
  console.log('--- Step 1: Updating Web Assets ---');
  fs.writeFileSync(path.resolve('www/icon.svg'), svgFull, 'utf8');
  await sharp(Buffer.from(svgFull)).resize(512, 512).png().toFile('www/icon.png');
  await sharp(Buffer.from(svgFull)).resize(192, 192).png().toFile('www/icon-192.png');
  console.log('✓ www/icon.svg, www/icon.png, www/icon-192.png updated.');

  console.log('--- Step 2: Updating Android Launcher Background Color ---');
  const bgXmlPath = 'android/app/src/main/res/values/ic_launcher_background.xml';
  fs.writeFileSync(bgXmlPath, `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#070d14</color>
</resources>
`, 'utf8');
  console.log('✓ ic_launcher_background set to #070d14');

  console.log('--- Step 3: Generating Android Launcher Mipmaps ---');
  const densities = [
    { dir: 'mipmap-mdpi', iconSize: 48, fgSize: 108 },
    { dir: 'mipmap-hdpi', iconSize: 72, fgSize: 162 },
    { dir: 'mipmap-xhdpi', iconSize: 96, fgSize: 216 },
    { dir: 'mipmap-xxhdpi', iconSize: 144, fgSize: 324 },
    { dir: 'mipmap-xxxhdpi', iconSize: 192, fgSize: 432 },
  ];

  for (const d of densities) {
    const dirPath = path.resolve('android/app/src/main/res', d.dir);

    // 1. ic_launcher.png (Squircle standard)
    await sharp(Buffer.from(svgFull))
      .resize(d.iconSize, d.iconSize)
      .png()
      .toFile(path.join(dirPath, 'ic_launcher.png'));

    // 2. ic_launcher_round.png (Circular masked)
    const baseCircle = await sharp(Buffer.from(svgFull))
      .resize(d.iconSize, d.iconSize)
      .composite([{
        input: circleMaskSvg(d.iconSize),
        blend: 'dest-in'
      }])
      .png()
      .toFile(path.join(dirPath, 'ic_launcher_round.png'));

    // 3. ic_launcher_foreground.png (Adaptive icon foreground with safe zone)
    await sharp(Buffer.from(svgForeground))
      .resize(d.fgSize, d.fgSize)
      .png()
      .toFile(path.join(dirPath, 'ic_launcher_foreground.png'));

    console.log(`✓ Generated ${d.dir} icons.`);
  }

  console.log('--- Step 4: Generating Splash Screens ---');
  const splashTargets = [
    { path: 'android/app/src/main/res/drawable/splash.png', w: 480, h: 320 },
    { path: 'android/app/src/main/res/drawable-land-hdpi/splash.png', w: 800, h: 480 },
    { path: 'android/app/src/main/res/drawable-land-mdpi/splash.png', w: 480, h: 320 },
    { path: 'android/app/src/main/res/drawable-land-xhdpi/splash.png', w: 1280, h: 720 },
    { path: 'android/app/src/main/res/drawable-land-xxhdpi/splash.png', w: 1600, h: 960 },
    { path: 'android/app/src/main/res/drawable-land-xxxhdpi/splash.png', w: 1920, h: 1280 },
    { path: 'android/app/src/main/res/drawable-port-hdpi/splash.png', w: 480, h: 800 },
    { path: 'android/app/src/main/res/drawable-port-mdpi/splash.png', w: 320, h: 480 },
    { path: 'android/app/src/main/res/drawable-port-xhdpi/splash.png', w: 720, h: 1280 },
    { path: 'android/app/src/main/res/drawable-port-xxhdpi/splash.png', w: 960, h: 1600 },
    { path: 'android/app/src/main/res/drawable-port-xxxhdpi/splash.png', w: 1280, h: 1920 },
  ];

  for (const s of splashTargets) {
    const isPort = s.h >= s.w;
    const logoScale = isPort ? Math.round(s.w * 0.42) : Math.round(s.h * 0.42);

    const logoBuf = await sharp(Buffer.from(svgFull))
      .resize(logoScale, logoScale)
      .png()
      .toBuffer();

    const splashSvg = Buffer.from(`
      <svg width="${s.w}" height="${s.h}">
        <defs>
          <linearGradient id="spBg" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#0c151f"/>
            <stop offset="55%" stop-color="#070d14"/>
            <stop offset="100%" stop-color="#05080c"/>
          </linearGradient>
        </defs>
        <rect width="${s.w}" height="${s.h}" fill="url(#spBg)"/>
      </svg>
    `);

    const left = Math.round((s.w - logoScale) / 2);
    const top = Math.round((s.h - logoScale) / 2);

    await sharp(splashSvg)
      .composite([{ input: logoBuf, top, left }])
      .png()
      .toFile(s.path);

    console.log(`✓ Rendered splash: ${s.path} (${s.w}x${s.h})`);
  }

  console.log('\nAll native and web assets generated successfully!');
}

generateAll().catch(console.error);

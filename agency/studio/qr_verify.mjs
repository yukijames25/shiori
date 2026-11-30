#!/usr/bin/env node
// node agency/studio/qr_verify.mjs
// qr.mjs が作る QR コードを、別の実装（OpenCV の QRCodeDetector）で読み取って、元の文字に戻るかを確かめる。
// Python 3 と opencv-python（cv2）・numpy が要る（自動テストには入れていない。入っていなければ「確かめられない」と出して終わる）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { qrMatrix } from './qr.mjs';

const cases = [
  'A', 'tel:+81-3-0000-0000', 'https://example.com/shiori/sg-2026-10.html',
  'https://example.co.jp/しおり/沖縄の旅-2026年10月.html?x=1', 'x'.repeat(120), 'https://example.com/' + 'a'.repeat(190),
];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shiori-qr-'));
const json = path.join(tmp, 'cases.json');
fs.writeFileSync(json, JSON.stringify(cases.map((t) => ({ t, m: qrMatrix(t).map((r) => r.map((c) => (c ? 1 : 0))) }))));
const py = `
import json, sys
try:
    import numpy as np, cv2
except Exception as e:
    print('SKIP', e); sys.exit(3)
det = cv2.QRCodeDetector()
bad = 0
for c in json.load(open(sys.argv[1], encoding='utf8')):
    m = np.array(c['m'], dtype=np.uint8); n = m.shape[0]
    img = np.full((n + 8, n + 8), 255, dtype=np.uint8); img[4:4+n, 4:4+n] = (1 - m) * 255
    img = cv2.resize(img, ((n + 8) * 8, (n + 8) * 8), interpolation=cv2.INTER_NEAREST)
    val, _, _ = det.detectAndDecode(img)
    ok = val == c['t']; bad += 0 if ok else 1
    print(('ok  ' if ok else 'NG  ') + str(n) + ' ' + c['t'][:50])
sys.exit(1 if bad else 0)
`;
const pyFile = path.join(tmp, 'check.py');
fs.writeFileSync(pyFile, py);
const r = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', pyFile, json], { encoding: 'utf8' });
process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || '');
fs.rmSync(tmp, { recursive: true, force: true });
if (r.status === 3 || r.error) { console.log('Python と OpenCV がないので、確かめられません。'); process.exit(0); }
console.log(r.status === 0 ? `${cases.length} 件とも、OpenCV で読み取ると元の文字に戻った。` : '読み取れない・違う文字になったものがある。');
process.exit(r.status ?? 1);

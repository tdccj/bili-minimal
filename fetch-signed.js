#!/usr/bin/env node
/* 从 AMO 取回「当前版本」的已签名 xpi
 *
 * 用途：同一版本 AMO 只能签一次，万一本地 dist/signed 被删了（比如手动清了 dist），
 *       不用升版本重签，直接从 AMO 下载回来即可。
 *
 * 用法：node fetch-signed.js        → dist/signed/bilibili-minimal-firefox-signed.xpi
 * 需要：~/.amo.env 里的 AMO_API_KEY / AMO_API_SECRET（与 sign.sh 共用）
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const VERSION = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const ADDON_ID = 'biliminimal@bmm.local';
const OUT = path.join(ROOT, 'dist', 'signed', `bilibili-minimal-firefox-signed-${VERSION}.xpi`);

function readCredentials() {
  const envPath = path.join(process.env.HOME || '', '.amo.env');
  const fromEnv = { key: process.env.AMO_API_KEY, secret: process.env.AMO_API_SECRET };
  if (fromEnv.key && fromEnv.secret) return fromEnv;
  if (!fs.existsSync(envPath)) throw new Error('缺少凭据：既没有环境变量，也没有 ~/.amo.env');
  const text = fs.readFileSync(envPath, 'utf8');
  const grab = (name) => {
    const m = text.match(new RegExp(`${name}=(.*)`));
    return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
  };
  return { key: grab('AMO_API_KEY'), secret: grab('AMO_API_SECRET') };
}

function makeJwt(key, secret) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    b64({ alg: 'HS256', typ: 'JWT' }) +
    '.' +
    b64({ iss: key, jti: crypto.randomBytes(8).toString('hex'), iat: now, exp: now + 120 });
  return unsigned + '.' + crypto.createHmac('sha256', secret).update(unsigned).digest('base64url');
}

(async () => {
  const { key, secret } = readCredentials();
  if (!key || !secret) throw new Error('AMO_API_KEY / AMO_API_SECRET 为空');
  const auth = { Authorization: 'JWT ' + makeJwt(key, secret) };

  /* 国内 api.addons.mozilla.org 常常 DNS 不通，而 addons.mozilla.org/api/v5 可达
   * （web-ext 提交用的就是后者），两个都试一遍。 */
  const API_BASES = ['https://addons.mozilla.org/api/v5', 'https://api.addons.mozilla.org/api/v5'];

  let json = null;
  const errors = [];
  for (const base of API_BASES) {
    const api = `${base}/addons/addon/${encodeURIComponent(ADDON_ID)}/versions/${VERSION}/`;
    try {
      const res = await fetch(api, { headers: auth });
      if (res.status === 404) {
        errors.push(`AMO 上没有 v${VERSION}（404）——这次提交没成功，重跑 ./sign.sh`);
        continue;
      }
      if (!res.ok) {
        errors.push(`HTTP ${res.status}（${base}）`);
        continue;
      }
      json = await res.json();
      break;
    } catch (err) {
      errors.push(`连不上 ${base}`);
    }
  }
  /* 第一个 base 是主用域名，它的错误最有意义；api.addons 在国内经常不可达，别让它盖掉真相 */
  if (!json) throw new Error(errors[0] + (errors.length > 1 ? `（另：${errors.slice(1).join('；')}）` : ''));

  /* 坑：版本记录提交成功后，AMO 可能还在自动审核（file.status = unreviewed），
   * 这时 file.url 给的是「未签名」的 zip。不检查状态会把假包当签名包存下来。 */
  const fileStatus = (json.file && json.file.status) || 'unknown';
  if (fileStatus !== 'public') {
    throw new Error(
      `v${VERSION} 还没签完（file.status = ${fileStatus}）。` +
        'AMO 自动审核完成后重跑一次；期间不要用 dist/signed/ 里的包安装。'
    );
  }

  const fileUrl = json.file && json.file.url;
  if (!fileUrl) throw new Error('返回里没有 file.url');

  const dl = await fetch(fileUrl, { headers: auth, redirect: 'follow' });
  if (!dl.ok) throw new Error(`下载失败 HTTP ${dl.status}（${dl.headers.get('content-type')}）`);
  const buf = Buffer.from(await dl.arrayBuffer());

  /* 双保险：签名包必定含 META-INF（cose.sig / mozilla.rsa），否则是未签名 zip */
  const signed = buf.includes(Buffer.from('META-INF/cose.sig')) || buf.includes(Buffer.from('META-INF/mozilla.rsa'));
  if (!signed) throw new Error('下载到的包里没有 META-INF 签名，说明 AMO 尚未完成签名，拒绝保存');

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, buf);

  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  console.log(`已取回 v${VERSION} 签名包：${path.relative(ROOT, OUT)}（${(buf.length / 1024).toFixed(0)}K）`);
  console.log(`sha256: ${sha}`);
  if (json.file.hash) {
    const want = String(json.file.hash).replace(/^sha256:/, '');
    console.log(want === sha ? '与 AMO 记录的 hash 一致 ✓' : `注意：与 AMO 记录不一致（AMO: ${want}）`);
  }
})().catch((err) => {
  console.error('失败：' + err.message);
  process.exit(1);
});
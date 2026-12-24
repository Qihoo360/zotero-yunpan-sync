import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const version = packageJson.version;
const production = {
  oauthIssuer: 'https://mcp.yunpan.com',
  openApiUrl: 'https://openapi.eyun.360.cn/intf.php',
  webdavUrl: 'https://openapi.eyun.360.cn/dav',
  officialSiteUrl: 'https://www.yunpan.com/',
  feedbackUrl: 'https://www.yunpan.com/resource/html/feedback.html',
  groupChatUrl: 'https://www.yunpan.com/v2/ai/joinus'
};

// This is the public OpenAPI protocol signing constant used by the existing
// client. It is not a user credential or a WebDAV password.
const openApiSigningSecret = 'e7b24b112a44fdd9ee93bdf998c6ca0e';
const output = join(root, 'build');

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of ['manifest.json', 'chrome.manifest', 'bootstrap.js', 'README.md', 'LICENSE', 'icon.png']) {
  await cp(join(root, file), join(output, file));
}
await mkdir(join(output, 'content'), { recursive: true });
for (const file of ['plugin.js', 'preferences.xhtml', 'preferences.js', 'pane.xhtml', 'pane.js']) {
  await cp(join(root, 'content', file), join(output, 'content', file));
}
const template = await readFile(join(root, 'config.template.js'), 'utf8');
const cloudDriveLogo = 'data:image/png;base64,' + (await readFile(join(root, 'cloud-drive-logo.png'))).toString('base64');
const config = template
  .replaceAll('__OAUTH_ISSUER__', production.oauthIssuer)
  .replaceAll('__OPENAPI_URL__', production.openApiUrl)
  .replaceAll('__WEBDAV_URL__', production.webdavUrl)
  .replaceAll('__OFFICIAL_SITE_URL__', production.officialSiteUrl)
  .replaceAll('__FEEDBACK_URL__', production.feedbackUrl)
  .replaceAll('__GROUP_CHAT_URL__', production.groupChatUrl)
  .replaceAll('__BUILD_ENVIRONMENT__', 'production')
  .replaceAll('__OPENAPI_SIGNING_SECRET__', openApiSigningSecret)
  .replaceAll('__CLOUD_DRIVE_LOGO__', cloudDriveLogo);
await writeFile(join(output, 'content', 'config.js'), config);
const xpi = join(root, '360aicloud.xpi');
await rm(xpi, { force: true });
execFileSync('zip', ['-qr', xpi, '.'], { cwd: output, stdio: 'inherit' });
console.log(xpi);

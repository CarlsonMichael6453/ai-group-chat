// Publishes dist/ to the gh-pages branch (GitHub Pages serves it over HTTPS).
import { execSync } from 'node:child_process';
import { mkdtempSync, cpSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const remote = execSync('git remote get-url origin').toString().trim();
const dir = mkdtempSync(join(tmpdir(), 'pages-'));
cpSync('dist', dir, { recursive: true });
writeFileSync(join(dir, '.nojekyll'), '');
const run = (c) => execSync(c, { cwd: dir, stdio: 'inherit' });
run('git init -q -b gh-pages');
run('git add -A');
run('git -c user.name="ai-group-chat deploy" -c user.email="deploy@users.noreply.github.com" commit -q -m "Deploy web app"');
run(`git push -f ${remote} gh-pages`);
console.log('Pushed to gh-pages.');

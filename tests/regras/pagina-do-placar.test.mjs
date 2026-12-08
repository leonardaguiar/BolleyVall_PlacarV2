// Grupo 1 · Coerência da página do placar: todo id que public/app.js usa existe em app/page.jsx (a página real)
// e em tests/apoio/placar.html (a cópia usada nos testes). Se o page.jsx mudar, este teste avisa que a cópia
// precisa ser ajustada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { RAIZ } from '../apoio/navegador.mjs';

const ler = arquivo => readFileSync(path.join(RAIZ, arquivo), 'utf8');
const appJs = ler('public/app.js');
const pageJsx = ler('app/page.jsx');
const placarHtml = ler('tests/apoio/placar.html');

const idsDe = texto => new Set([...texto.matchAll(/\bid="([A-Za-z][\w-]*)"/g)].map(m => m[1]));
const idsDaPagina = idsDe(pageJsx), idsDaCopia = idsDe(placarHtml);

// ids usados pelo app.js: getElementById('x'), setupPicker('a','dotsA','swatchesA') e ids usados como variável
// global (o app.js usa installCancel sem getElementById)
function idsUsadosPeloApp() {
  const ids = new Set([...appJs.matchAll(/getElementById\('([\w-]+)'\)/g)].map(m => m[1]));
  [...appJs.matchAll(/setupPicker\('\w+','(\w+)','(\w+)'\)/g)].forEach(m => { ids.add(m[1]); ids.add(m[2]); });
  idsDaCopia.forEach(id => { if (new RegExp('(^|[^\\w.\'"#-])' + id + '\\s*\\.').test(appJs)) ids.add(id); });
  return [...ids].sort();
}

test('Página do placar: todo id usado por public/app.js existe em app/page.jsx e em tests/apoio/placar.html', () => {
  const usados = idsUsadosPeloApp();
  assert.ok(usados.length >= 25, 'ids encontrados no app.js: ' + usados.length);
  assert.deepEqual(usados.filter(id => !idsDaPagina.has(id)), [], 'faltando em app/page.jsx');
  assert.deepEqual(usados.filter(id => !idsDaCopia.has(id)), [], 'faltando em tests/apoio/placar.html');
});

test('Página do placar: as setas (.stepper com data-key e data-delta) existem nas duas páginas', () => {
  for (const [nome, texto] of [['app/page.jsx', pageJsx], ['tests/apoio/placar.html', placarHtml]]) {
    assert.match(texto, /stepper/, nome);
    assert.match(texto, /data-key/, nome);
    assert.match(texto, /data-delta/, nome);
  }
});

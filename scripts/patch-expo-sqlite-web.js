/* global __dirname */
// expo-sqlite 55.x (web): a resposta síncrona do Worker grava o tamanho com
// `resultArray.set(new Uint32Array([length]), 0)` num Uint8Array, que guarda só o byte
// mais baixo do número. Toda resposta síncrona acima de 255 bytes chega truncada e o
// JSON.parse falha ("Expected ',' or ']' after array element"); o drizzle usa o caminho
// síncrono, então listas de vídeos vinham vazias no PC. Corrigido upstream (58.x) com a
// mesma linha que aplicamos aqui.
// Além disso, o buffer da resposta tem 1 MB fixo: com ~2,4 mil vídeos a lista passa disso e
// volta vazia. Subimos para 32 MB (memória reservada sob demanda). Rever ao subir de SDK.
const fs = require('node:fs');
const path = require('node:path');

const target = path.join(__dirname, '..', 'node_modules', 'expo-sqlite', 'web', 'WorkerChannel.ts');

if (!fs.existsSync(target)) {
  process.exit(0);
}

let source = fs.readFileSync(target, 'utf8');
const patches = [
  [
    'resultArray.set(new Uint32Array([length]), 0);',
    'new Uint32Array(resultBuffer, 0, 1)[0] = length;',
  ],
  ['new SharedArrayBuffer(1024 * 1024);', 'new SharedArrayBuffer(32 * 1024 * 1024);'],
];

for (const [from, to] of patches) {
  if (source.includes(to)) continue;
  if (!source.includes(from)) {
    throw new Error(`Unexpected expo-sqlite WorkerChannel format: ${target}`);
  }
  source = source.replace(from, to);
}

fs.writeFileSync(target, source);

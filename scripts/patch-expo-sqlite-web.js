/* global __dirname */
// expo-sqlite 55.x (web): a resposta síncrona do Worker grava o tamanho com
// `resultArray.set(new Uint32Array([length]), 0)` num Uint8Array, que guarda só o byte
// mais baixo do número. Toda resposta síncrona acima de 255 bytes chega truncada e o
// JSON.parse falha ("Expected ',' or ']' after array element"); o drizzle usa o caminho
// síncrono, então listas de vídeos vinham vazias no PC. Corrigido upstream (58.x) com a
// mesma linha que aplicamos aqui. Remover ao subir para um SDK com a correção.
const fs = require('node:fs');
const path = require('node:path');

const target = path.join(__dirname, '..', 'node_modules', 'expo-sqlite', 'web', 'WorkerChannel.ts');

if (!fs.existsSync(target)) {
  process.exit(0);
}

const source = fs.readFileSync(target, 'utf8');
const from = 'resultArray.set(new Uint32Array([length]), 0);';
const to = 'new Uint32Array(resultBuffer, 0, 1)[0] = length;';

if (source.includes(to)) {
  process.exit(0);
}

if (!source.includes(from)) {
  throw new Error(`Unexpected expo-sqlite WorkerChannel format: ${target}`);
}

fs.writeFileSync(target, source.replace(from, to));

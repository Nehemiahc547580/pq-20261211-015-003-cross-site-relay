import {resolve} from 'node:path';
import {visits} from './session.js';
import {portal} from './http.js';

const variant = process.env.VISIT_BUILD ?? 'split';
if (!['single', 'split'].includes(variant)) throw new Error('不支持该构建');
const model = visits(process.env.VISIT_DB ?? 'visits.sqlite');
const server = portal(model, resolve('dist', variant));
server.listen(Number(process.env.PORT ?? 8080), '127.0.0.1', () =>
  console.log('流动车到场调度台 http://127.0.0.1:' + server.address().port));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close(() => model.close()));

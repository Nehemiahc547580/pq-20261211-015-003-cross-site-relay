import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname, join} from 'node:path';
import {Decision, must} from '../station/availability.js';
import {shiftSheet} from '../station/report.js';

const types = {'.js': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8'};
const assetPath = /^(?:chunks\/)?[\w-]+\.(?:js|html|css)$/u;

function emit(response, code, type, body, headers) {
  response.writeHead(code, {'content-type': type, ...headers});
  response.end(body);
}

function json(res, code, data) {
  emit(res, code, 'application/json; charset=utf-8', JSON.stringify(data), {'cache-control': 'no-store'});
}

async function payload(request) {
  must(request.headers['content-type']?.split(';')[0] === 'application/json', 'wrong_type',
    '此入口接收 JSON', 415);
  let total = 0;
  const pieces = [];
  for await (const piece of request) {
    total += piece.length;
    if (total <= 4096) pieces.push(piece);
  }
  must(total <= 4096, 'body_size', '提交内容超过长度限制', 413);
  let answer;
  try {
    answer = JSON.parse(Buffer.concat(pieces).toString());
  } catch {
    throw new Decision('bad_data', '无法解析提交的数据', 400);
  }
  must(answer && typeof answer === 'object' && !Array.isArray(answer), 'bad_data',
    '提交内容应为办理对象', 400);
  return answer;
}

function parameter(url, key) {
  const value = url.searchParams.get(key);
  if (value === null) return null;
  must(/^\d{1,4}$/u.test(value), 'invalid_time', '可赴时间须为当天的分钟数', 422);
  return Number(value);
}

function readReport(url, model, response) {
  const summary = url.pathname.match(/^\/api\/report\/([a-z]+)(?:\/([a-z-]+)(\.txt)?)?$/u);
  if (!summary) return false;
  const [, site, target, attachment] = summary;
  if (!target) {
    json(response, 200, model.register(site));
  } else {
    const record = model.brief(site, target, parameter(url, 'from'), parameter(url, 'through'));
    if (attachment) {
      const batch = model.register(site);
      const text = shiftSheet(record.at, record, batch.slots, batch.now);
      emit(response, 200, 'text/plain; charset=utf-8', text, {
        'cache-control': 'no-store', 'content-disposition': 'attachment; filename="' + target + '.txt"',
      });
    } else json(response, 200, record);
  }
  return true;
}

function get(url, model) {
  const {pathname: path} = url;
  if (path === '/api/sites') return model.board();
  if (path === '/api/alternatives') {
    return model.alternatives({
      role: url.searchParams.get('role'),
      site: url.searchParams.get('site'),
      start: parameter(url, 'start'),
      end: parameter(url, 'end'),
    });
  }
  const options = path.match(/^\/api\/slots\/([a-z]+)$/u);
  if (options) return model.options(options[1], {
    role: url.searchParams.get('role'),
    start: parameter(url, 'start'),
    end: parameter(url, 'end'),
  });
  const pass = path.match(/^\/api\/ticket\/([a-zA-Z0-9]+)(?:\/(history|arrival))?$/u);
  if (pass) {
    const [, code, mode] = pass;
    if (mode === 'history') return model.history(code);
    if (mode === 'arrival') return model.arrival(code);
    return model.read(code);
  }
  const desk = path.match(/^\/api\/desk\/([a-z]+)$/u);
  if (desk) return model.door(desk[1]);
  throw new Decision('missing', '没有这个服务地址', 404);
}

export function portal(model, directory) {
  return createServer(async (request, response) => {
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'POST') {
        const operation = url.pathname.match(/^\/api\/actions\/([a-z-]+)$/u);
        must(operation, 'missing', '没有这个办理地址', 404);
        const input = await payload(request);
        const result = model.submit(operation[1], request.headers['x-operation'], input);
        return json(response, result.reused ? 200 : 201, result);
      }
      must(request.method === 'GET', 'method', '此入口仅支持读取', 405);
      if (url.pathname.startsWith('/api/')) {
        if (readReport(url, model, response)) return;
        const downloadable = url.pathname.match(/^\/api\/ticket\/([a-f0-9]{16})\.txt$/u);
        if (downloadable) return emit(response, 200, 'text/plain; charset=utf-8', model.printable(downloadable[1]),
          {'cache-control': 'no-store', 'content-disposition': 'attachment; filename="arrival-pass.txt"'});
        return json(response, 200, get(url, model));
      }
      const local = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      must(assetPath.test(local), 'missing', '没有这个页面', 404);
      const body = await readFile(join(directory, local)).catch(error => {
        if (error.code === 'ENOENT') throw new Decision('missing', '没有此静态资源', 404);
        throw error;
      });
      emit(response, 200, types[extname(local)], body, {'content-length': body.length,
        'cache-control': local.includes('/') ? 'public, max-age=31536000, immutable' : 'no-cache'});
    } catch (error) {
      if (error instanceof Decision) return json(response, error.status,
        {code: error.code, message: error.message, details: error.details});
      console.error(error);
      json(response, 500, {code: 'service', message: '服务暂时不可用'});
    }
  });
}

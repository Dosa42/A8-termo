import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUpstreamHeaders,
  decodeTtydFrame,
  decodeZvmMessage,
  encodeTtydHandshake,
  encodeTtydInput,
  encodeTtydResize,
  encodeZvmInput,
  encodeZvmResize,
  extractShellCommands,
  parseUpstreamUrl,
  stripAnsiAndTail,
} from './pty-protocol';

test('parseUpstreamUrl normalizes https ttyd URL to wss /ws', () => {
  const res = parseUpstreamUrl('https://fernlike-profusely-stunner.ngrok-free.dev', 'ttyd');
  assert.equal(res.ok, true);
  assert.equal(res.url, 'wss://fernlike-profusely-stunner.ngrok-free.dev/ws');
});

test('parseUpstreamUrl preserves zvm wss /ws path', () => {
  const res = parseUpstreamUrl('wss://harpist-arbitrate-elbow.ngrok-free.dev/ws', 'zvm-json');
  assert.equal(res.ok, true);
  assert.equal(res.url, 'wss://harpist-arbitrate-elbow.ngrok-free.dev/ws');
});

test('parseUpstreamUrl blocks loopback and private SSRF targets', () => {
  assert.equal(parseUpstreamUrl('ws://127.0.0.1:7681/ws', 'zvm-json').ok, false);
  assert.equal(parseUpstreamUrl('ws://localhost:3000/ws', 'zvm-json').ok, false);
  assert.equal(parseUpstreamUrl('wss://169.254.169.254/ws', 'zvm-json').ok, false);
  assert.equal(parseUpstreamUrl('ws://192.168.1.39:7681/ws', 'ttyd').ok, false);
});

test('buildUpstreamHeaders encodes Basic auth and ngrok skip warning', () => {
  const headers = buildUpstreamHeaders('basic', 'uagl-a8-admin', 'secret123', true);
  assert.equal(headers['ngrok-skip-browser-warning'], '1');
  assert.equal(
    headers['Authorization'],
    'Basic ' + Buffer.from('uagl-a8-admin:secret123', 'utf8').toString('base64')
  );
});

test('ZVM JSON protocol encode and decode round-trips cleanly', () => {
  assert.equal(encodeZvmInput('ls -la\n'), '{"type":"input","data":"ls -la\\n"}');
  assert.equal(encodeZvmResize(120, 36), '{"type":"resize","cols":120,"rows":36}');
  assert.deepEqual(decodeZvmMessage('{"type":"output","data":"jackpotlte:/# "}'), {
    kind: 'output',
    text: 'jackpotlte:/# ',
  });
  assert.deepEqual(decodeZvmMessage('plain output'), {
    kind: 'output',
    text: 'plain output',
  });
});

test('ttyd binary framing encodes and decodes correctly', () => {
  const handshake = JSON.parse(encodeTtydHandshake('tok', 100, 30));
  assert.equal(handshake.AuthToken, 'tok');
  assert.equal(handshake.columns, 100);
  assert.equal(handshake.rows, 30);

  const inputBuf = encodeTtydInput('pwd\r');
  assert.equal(inputBuf.toString('utf8'), '0pwd\r');

  const resizeBuf = encodeTtydResize(80, 24);
  assert.equal(resizeBuf.toString('utf8'), '1{"columns":80,"rows":24}');

  assert.deepEqual(decodeTtydFrame(Buffer.from('0hello\n')), {
    kind: 'output',
    text: 'hello\n',
  });
  assert.deepEqual(decodeTtydFrame(Buffer.from('1/bin/bash -i (jackpotlte)')), {
    kind: 'title',
    text: '/bin/bash -i (jackpotlte)',
  });
});

test('stripAnsiAndTail strips escape codes and keeps tail lines', () => {
  const sample = '\x1b[32mjackpotlte:/#\x1b[0m ls\r\nbin\r\netc\r\nvar';
  assert.equal(stripAnsiAndTail(sample, 2), 'etc\nvar');
});

test('extractShellCommands extracts unique bash code blocks without comments', () => {
  const md = `Kontrol edin:\n\`\`\`bash\n# yorum\nip -4 addr\n\`\`\`\nVe:\n\`\`\`sh\nfree -m\n\`\`\``;
  assert.deepEqual(extractShellCommands(md), ['ip -4 addr', 'free -m']);
});

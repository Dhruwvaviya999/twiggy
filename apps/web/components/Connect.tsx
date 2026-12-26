'use client';
import { useState } from 'react';
import { api } from './lib';

export function Connect() {
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const url = `${location.origin}/mcp`;
  const t = token || 'YOUR_TOKEN';
  const configs: [string, string, string][] = [
    ['Cursor', 'Add to ~/.cursor/mcp.json', JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)],
    ['Claude Desktop', 'Settings, Developer, Edit config. Needs Node.js.', JSON.stringify({ mcpServers: { twiggy: { command: 'npx', args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${AUTH}'], env: { AUTH: `Bearer ${t}` } } } }, null, 2)],
    ['MCP Inspector', 'Run in a terminal', `npx @modelcontextprotocol/inspector --cli ${url} --transport http --header "Authorization: Bearer ${t}" --method tools/list`],
  ];
  const copy = async (name: string, text: string) => { await navigator.clipboard.writeText(text); setCopied(name); setTimeout(() => setCopied(''), 1500); };
  return (
    <main className="page">
      <h2>Order from your own assistant</h2>
      <p>Any MCP client can use the same tools as Genie, with your diet, allergies and budget applied. Create a token, then paste one of these.</p>
      {token ? <p className="good">Token created and filled in below. It is shown only once and works for 90 days.</p>
        : <button className="primary" onClick={() => api<{ token: string }>('/tokens', 'POST', { label: 'MCP client' }).then((r) => setToken(r.token), (e) => setError(e.message))}>Create token</button>}
      {error && <p className="error" role="alert">{error}</p>}
      {configs.map(([name, where, text]) => (
        <section key={name} className="card">
          <h3>{name}<button className="link" onClick={() => copy(name, text)}>{copied === name ? 'Copied' : 'Copy'}</button></h3>
          <p className="hint">{where}</p>
          <pre>{text}</pre>
        </section>
      ))}
      <p className="hint">Treat the token like a password: whoever has it can order as you.</p>
    </main>
  );
}

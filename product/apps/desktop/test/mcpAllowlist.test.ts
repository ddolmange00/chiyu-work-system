// MCP 서버가 내는 도구와 CLI 허용 목록이 어긋나면, dontAsk 모드에서 에이전트가 쓸 수 있어야 할 도구가
// 조용히 거부된다(2026-10-13 keyword_filters·budget_plan 이 이렇게 빠져 있었다). 둘을 맞춰 둔다.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MARKETING_MCP_NAME, MARKETING_MCP_TOOLS } from '../src/main/claudeCliRuntime.js';

const server = readFileSync(new URL('../marketing/engine/mcp_server.py', import.meta.url), 'utf8');

function serverTools(): string[] {
  // HANDLERS = { "도구": 함수, ... } 의 키가 서버가 실제로 처리하는 도구다.
  const block = server.slice(server.indexOf('HANDLERS: dict'));
  const body = block.slice(block.indexOf('{') + 1, block.indexOf('\n}'));
  return [...body.matchAll(/^\s*"([a-z_]+)"\s*:/gm)].map((match) => match[1]).sort();
}

describe('마케팅 MCP 허용 목록', () => {
  it('서버가 처리하는 도구는 모두 허용 목록에 있다', () => {
    const allowed = MARKETING_MCP_TOOLS.map((tool) => tool.replace(`mcp__${MARKETING_MCP_NAME}__`, '')).sort();
    const tools = serverTools();
    expect(tools.length).toBeGreaterThanOrEqual(26);
    expect(tools.filter((tool) => !allowed.includes(tool))).toEqual([]);
  });

  it('허용 목록에는 서버에 없는 도구가 없다', () => {
    const tools = serverTools();
    const allowed = MARKETING_MCP_TOOLS.map((tool) => tool.replace(`mcp__${MARKETING_MCP_NAME}__`, ''));
    expect(allowed.filter((tool) => !tools.includes(tool))).toEqual([]);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { runSmoke } from '../scripts/smoke-openrouter.js';

const config = { model: 'test/fake', maxTokens: 96, providerBudgetUsd: 0.10 };
const key = 'synthetic-only-not-a-valid-key';
const completion = (content: string, cost = 0.0001) => Response.json({
  choices: [{ message: { content } }], internal: key,
  usage: { prompt_tokens: 17, completion_tokens: 6, total_tokens: 23, cost, provider_detail: key },
});
const correct = JSON.stringify({ line_id: 'synthetic-01', row_type: 'work' });
describe('OpenRouter standalone smoke: injected fetch only', () => {
  it('200: one structured synthetic request, bounded tokens; only safe numeric usage and Zod verdict returned', async () => {
    const fake = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('authorization') === 'Bearer ' + key).toBe(true);
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ model: config.model, max_tokens: 96, stream: false,
        response_format: { type: 'json_schema', json_schema: { strict: true } }, provider: { allow_fallbacks: false } });
      expect(body.messages).toHaveLength(2); expect(body.messages[1].content).toContain('synthetic-01');
      expect(String(init?.body).includes(key)).toBe(false);
      return completion(correct);
    });
    const result = await runSmoke(config, key, fake);
    expect(result).toEqual({ model: config.model, elapsedMs: expect.any(Number), status: 'ok', httpStatus: 200,
      zodValid: true, usage: { prompt_tokens: 17, completion_tokens: 6, total_tokens: 23, cost: 0.0001 } });
    expect(JSON.stringify(result).includes(key)).toBe(false);
    expect(fake).toHaveBeenCalledTimes(1);
  });
  it.each([401, 402, 429])('HTTP %i: one attempt, no error body or credentials in the result', async status => {
    const fake = vi.fn<typeof fetch>(async () => new Response(key, { status }));
    const r = await runSmoke(config, key, fake);
    expect(r).toMatchObject({ status: 'http_error', httpStatus: status, zodValid: null, usage: null });
    expect(JSON.stringify(r).includes(key)).toBe(false); expect(fake).toHaveBeenCalledTimes(1);
  });
  it('timeout: real abort signal cancels the fake transport, with no second call', async () => {
    const fake = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error(key)), { once: true });
    }));
    const r = await runSmoke(config, key, fake, 20);
    expect(r).toMatchObject({ status: 'timeout', httpStatus: null, zodValid: null });
    expect(JSON.stringify(r).includes(key)).toBe(false); expect(fake).toHaveBeenCalledTimes(1);
  });
  it.each(['{malformed', '{"line_id":"unknown","row_type":"work"}', '{"line_id":"synthetic-01","row_type":"material"}'])(
    'rejects malformed or wrong synthetic result without printing it', async text => {
      const fake = vi.fn<typeof fetch>(async () => completion(text));
      expect(await runSmoke(config, key, fake)).toMatchObject({ status: 'invalid_response', zodValid: false, httpStatus: 200 });
      expect(fake).toHaveBeenCalledTimes(1);
    });
  it('fails closed without key, at invalid limits, and on an actual usage over the attested budget', async () => {
    const fake = vi.fn<typeof fetch>(async () => completion(correct, 0.11));
    expect(await runSmoke(config, '', fake)).toMatchObject({ status: 'missing_key' });
    await expect(runSmoke({ ...config, maxTokens: 9999 }, key, fake)).rejects.toThrow();
    await expect(runSmoke({ ...config, providerBudgetUsd: 1 }, key, fake)).rejects.toThrow();
    expect(fake).not.toHaveBeenCalled();
    expect(await runSmoke(config, key, fake)).toMatchObject({ status: 'budget_exceeded', zodValid: true, usage: { cost: 0.11 } });
    expect(fake).toHaveBeenCalledTimes(1);
  });
});

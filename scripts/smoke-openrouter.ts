// Opt-in external smoke. Importing the module, --help and Vitest do not load a key or send a request.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { z } from 'zod';

const configSchema = z.object({
  model: z.string().max(150).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/),
  maxTokens: z.number().int().min(1).max(512),
  // An explicit attestation, NOT a per-request OpenRouter API parameter.
  providerBudgetUsd: z.number().positive().max(0.10),
});
type SmokeConfig = z.infer<typeof configSchema>;
const rowId = 'synthetic-01';
const answer = z.object({ line_id: z.literal(rowId), row_type: z.literal('work') }).strict();
const outputSchema = { type: 'object', additionalProperties: false, required: ['line_id', 'row_type'],
  properties: { line_id: { type: 'string', enum: [rowId] }, row_type: { type: 'string', enum: ['work', 'material'] } } };
const amount = z.number().nonnegative().finite();
const envelope = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).nonempty(),
  usage: z.object({ prompt_tokens: amount.int().optional(), completion_tokens: amount.int().optional(),
    total_tokens: amount.int().optional(), cost: amount.nullable().optional() }).optional().catch(undefined),
});
type Status = 'ok' | 'http_error' | 'timeout' | 'network_error' | 'invalid_response' | 'missing_key' | 'budget_exceeded';

export async function runSmoke(options: SmokeConfig, key: string, fetchImpl: typeof fetch, timeoutMs = 20_000) {
  const parsed = configSchema.safeParse(options);
  if (!parsed.success || (key && options.model.includes(key))) throw new Error('Invalid smoke configuration.');
  const { model, maxTokens } = parsed.data;
  const start = performance.now();
  let httpStatus: number | null = null;
  const result = (status: Status, valid: boolean | null = null, usage?: z.infer<typeof envelope>['usage']) => ({
    model, elapsedMs: Math.round(performance.now() - start), status, httpStatus, zodValid: valid,
    usage: usage ?? null, // numeric allowlist only; never raw provider content, headers or errors
  });
  if (!key.trim()) return result('missing_key');
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: maxTokens, temperature: 0, stream: false,
        provider: { require_parameters: true, allow_fallbacks: false },
        response_format: { type: 'json_schema', json_schema: { name: 'synthetic_estimate_row', strict: true, schema: outputSchema } },
        messages: [{ role: 'system', content: 'Classify the synthetic estimate row. Return only the specified JSON.' },
          { role: 'user', content: JSON.stringify({ line_id: rowId, description: 'Прокладка кабеля', unit: 'м' }) }] }),
    }); // exactly one attempt, no model list, key check, generation lookup, redirects or retries
    httpStatus = response.status;
    if (!response.ok) return result('http_error');
    let outer: unknown;
    try { outer = await response.json(); } catch { return signal.aborted ? result('timeout') : result('invalid_response', false); }
    const completion = envelope.safeParse(outer);
    if (!completion.success) return result('invalid_response', false);
    const { choices, usage } = completion.data;
    let valid = false;
    try { valid = answer.safeParse(JSON.parse(choices[0].message.content)).success; } catch { /* malformed JSON */ }
    if (typeof usage?.cost === 'number' && usage.cost > parsed.data.providerBudgetUsd) {
      return result('budget_exceeded', valid, usage);
    }
    return result(valid ? 'ok' : 'invalid_response', valid, usage);
  } catch {
    return result(signal.aborted ? 'timeout' : 'network_error');
  }
}

const help = [
  'По умолчанию ничего не отправляется. Для ручного запуска после отдельного разрешения:',
  'npm run smoke:openrouter -- --live --model provider/model --max-tokens 96 --provider-budget-usd 0.10',
  'Сначала задайте у OpenRouter лимит отдельного ключа (не более $0.10). Флаг подтверждает эту настройку;',
  'скрипт не устанавливает и не проверяет лимит у провайдера. max_tokens ограничивает только длину ответа.',
  'Ключ: переменная OPENROUTER_API_KEY или локальный .env в корне проекта. Не передавайте ключ аргументом.',
].join('\n');
async function main() {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean' }, live: { type: 'boolean' }, model: { type: 'string' },
    'max-tokens': { type: 'string' }, 'provider-budget-usd': { type: 'string' },
  } });
  if (values.help || !values.live) { console.log(help); return; }
  const config = configSchema.safeParse({ model: values.model, maxTokens: Number(values['max-tokens'] ?? 96),
    providerBudgetUsd: Number(values['provider-budget-usd']) });
  if (!config.success) throw new Error('Invalid configuration.');
  let key = process.env.OPENROUTER_API_KEY?.trim() ?? '';
  if (!key) {
    const envFile = new URL('../.env', import.meta.url);
    if (fs.existsSync(envFile)) {
      const local = parseEnv(fs.readFileSync(envFile, 'utf8')) as Record<string, string | undefined>;
      key = local.OPENROUTER_API_KEY?.trim() ?? '';
    }
  }
  const result = await runSmoke(config.data, key, fetch);
  console.log(JSON.stringify(result));
  if (result.status !== 'ok') process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { console.error('Ошибка параметров или локальной конфигурации. См. --help.'); process.exitCode = 1; });
}

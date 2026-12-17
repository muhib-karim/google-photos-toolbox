const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class LlmCredentialBlockerError extends Error {
  constructor(message, { status = 0, provider = 'unknown', detail = '' } = {}) {
    super(message);
    this.name = 'LlmCredentialBlockerError';
    this.status = status;
    this.provider = provider;
    this.detail = detail;
  }
}

export function resolveLlmConfig() {
  const overrideModel = (process.env.QA_LLM_MODEL || '').trim();

  if (process.env.OPENAI_API_KEY) {
    return {
      provider: 'openai',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      apiKey: process.env.OPENAI_API_KEY,
      models: overrideModel ? [overrideModel, 'gpt-4.1-mini'] : ['gpt-4.1-mini', 'gpt-4o-mini'],
      isGitHubModels: false,
      minIntervalMs: 600,
    };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return {
      provider: 'openrouter',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
      apiKey: process.env.OPENROUTER_API_KEY,
      models: overrideModel ? [overrideModel, 'openai/gpt-4.1-mini'] : ['openai/gpt-4.1-mini', 'openai/gpt-4o-mini'],
      isGitHubModels: false,
      minIntervalMs: 600,
    };
  }
  if (process.env.GEMINI_API_KEY) {
    return {
      provider: 'gemini',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, ''),
      apiKey: process.env.GEMINI_API_KEY,
      models: overrideModel ? [overrideModel, 'gemini-2.5-flash'] : ['gemini-2.5-flash', 'gemini-2.0-flash'],
      isGitHubModels: false,
      minIntervalMs: 800,
    };
  }
  if (process.env.GITHUB_TOKEN) {
    const defaults = ['openai/gpt-4.1-mini', 'openai/gpt-4o-mini', 'openai/gpt-4.1-nano'];
    const models = overrideModel
      ? [overrideModel, ...defaults.filter((m) => m !== overrideModel)]
      : defaults;
    return {
      provider: 'github-models',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://models.github.ai/inference').replace(/\/+$/, ''),
      apiKey: process.env.GITHUB_TOKEN,
      models,
      isGitHubModels: true,
      minIntervalMs: 4200,
    };
  }

  throw new LlmCredentialBlockerError(
    'No cloud LLM credentials available (missing OPENAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, and GITHUB_TOKEN).',
    { status: 0, provider: 'none' },
  );
}

function extractJsonObject(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error('Empty LLM completion content');
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim());
    }
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(trimmed.slice(first, last + 1));
    }
    throw new Error(`Invalid JSON from LLM: ${trimmed.slice(0, 200)}`);
  }
}

export class LlmClient {
  constructor() {
    this.config = resolveLlmConfig();
    this.modelIndex = 0;
    this.lastCallAt = 0;
    this.stats = {
      provider: this.config.provider,
      modelsUsed: [],
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      rateLimitRetries: 0,
      tokenFallbackUsed: 0,
    };
  }

  get currentModel() {
    return this.config.models[Math.min(this.modelIndex, this.config.models.length - 1)];
  }

  async waitForPacing() {
    const now = Date.now();
    const elapsed = now - this.lastCallAt;
    const jitter = Math.floor(Math.random() * 600);
    const waitMs = Math.max(0, this.config.minIntervalMs + jitter - elapsed);
    if (waitMs > 0) await sleep(waitMs);
    this.lastCallAt = Date.now();
  }

  async callChatJson({
    systemPrompt,
    userText,
    imageBase64Jpeg = null,
    maxTokens = 850,
    temperature = 0.2,
  }) {
    let stripImage = !imageBase64Jpeg;
    let promptText = userText;
    let lastError = null;

    for (let attempt = 0; attempt < 6; attempt++) {
      await this.waitForPacing();
      const model = this.currentModel;
      if (!this.stats.modelsUsed.includes(model)) this.stats.modelsUsed.push(model);

      const userContent = !stripImage && imageBase64Jpeg
        ? [
            { type: 'text', text: promptText },
            {
              type: 'image_url',
              image_url: {
                url: `data:image/jpeg;base64,${imageBase64Jpeg}`,
                detail: 'low',
              },
            },
          ]
        : promptText;

      const payload = {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
        response_format: { type: 'json_object' },
        temperature,
        max_tokens: maxTokens,
      };

      const endpoint = `${this.config.baseURL}/chat/completions`;
      let res;
      let bodyText = '';
      try {
        res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(45_000),
        });
        bodyText = await res.text();
      } catch (err) {
        lastError = err;
        await sleep(3000 + attempt * 2000);
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        throw new LlmCredentialBlockerError(
          `LLM endpoint returned HTTP ${res.status} (${this.config.provider}, model=${model}). Check GITHUB_TOKEN 'models: read' permission or provider API key.`,
          { status: res.status, provider: this.config.provider, detail: bodyText.slice(0, 400) },
        );
      }

      if (res.status === 413) {
        this.stats.tokenFallbackUsed += 1;
        stripImage = true;
        if (promptText.length > 9000) promptText = `${promptText.slice(0, 9000)}\n...(truncated for token budget)`;
        lastError = new Error(`HTTP 413 token limit on ${model}: ${bodyText.slice(0, 200)}`);
        continue;
      }

      if (res.status === 404 || (res.status === 400 && /model|unknown|unsupported/i.test(bodyText))) {
        if (this.modelIndex + 1 < this.config.models.length) {
          this.modelIndex += 1;
          lastError = new Error(`Model ${model} rejected (${res.status}): ${bodyText.slice(0, 200)}`);
          continue;
        }
        throw new Error(`Model ${model} error (${res.status}): ${bodyText.slice(0, 300)}`);
      }

      if (res.status === 429 || res.status >= 500) {
        this.stats.rateLimitRetries += 1;
        const retryHeader = Number.parseFloat(res.headers.get('retry-after') || '');
        const isDailyQuota = /UserByModelByDay|daily|day/i.test(bodyText);
        if (isDailyQuota && this.modelIndex + 1 < this.config.models.length) {
          this.modelIndex += 1;
          lastError = new Error(`Daily quota reached on ${model}; rotating to ${this.currentModel}`);
          await sleep(1500);
          continue;
        }
        const backoffMs = Number.isFinite(retryHeader) && retryHeader > 0
          ? Math.min(65_000, Math.round(retryHeader * 1000))
          : Math.min(45_000, 4000 * (attempt + 1));
        if (attempt >= 2 && this.modelIndex + 1 < this.config.models.length) {
          this.modelIndex += 1;
        }
        lastError = new Error(`HTTP ${res.status} on ${model}: ${bodyText.slice(0, 200)}`);
        await sleep(backoffMs);
        continue;
      }

      if (!res.ok) {
        throw new Error(`LLM HTTP ${res.status} on ${model}: ${bodyText.slice(0, 350)}`);
      }

      let data;
      try {
        data = JSON.parse(bodyText);
      } catch (err) {
        lastError = err;
        continue;
      }

      this.stats.calls += 1;
      if (data.usage) {
        this.stats.promptTokens += Number(data.usage.prompt_tokens || 0);
        this.stats.completionTokens += Number(data.usage.completion_tokens || 0);
      }

      const content = data?.choices?.[0]?.message?.content;
      try {
        return { parsed: extractJsonObject(content), model, visionUsed: !stripImage && Boolean(imageBase64Jpeg) };
      } catch (parseErr) {
        lastError = parseErr;
        promptText = `${promptText}\n\nIMPORTANT: Your previous response was not valid JSON (${parseErr.message}). Return ONLY a single valid JSON object.`;
        stripImage = true;
      }
    }

    throw lastError || new Error('LLM request failed after retries');
  }
}

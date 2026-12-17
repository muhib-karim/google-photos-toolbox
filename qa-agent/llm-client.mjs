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

  if (process.env.QA_LLM_API_KEY && process.env.QA_LLM_BASE_URL) {
    return {
      provider: 'custom-openai-compatible',
      baseURL: process.env.QA_LLM_BASE_URL.replace(/\/+$/, ''),
      apiKey: process.env.QA_LLM_API_KEY,
      models: [overrideModel || 'gpt-4.1-mini'],
      supportsVision: process.env.QA_LLM_VISION !== 'false',
      minIntervalMs: 500,
      timeoutMs: 60_000,
    };
  }
  if (process.env.OPENAI_API_KEY) {
    return {
      provider: 'openai',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      apiKey: process.env.OPENAI_API_KEY,
      models: overrideModel ? [overrideModel, 'gpt-4.1-mini'] : ['gpt-4.1-mini', 'gpt-4o-mini'],
      supportsVision: true,
      minIntervalMs: 600,
      timeoutMs: 60_000,
    };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return {
      provider: 'openrouter',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
      apiKey: process.env.OPENROUTER_API_KEY,
      models: overrideModel ? [overrideModel, 'openai/gpt-4.1-mini'] : ['openai/gpt-4.1-mini', 'openai/gpt-4o-mini'],
      supportsVision: true,
      minIntervalMs: 600,
      timeoutMs: 60_000,
    };
  }
  if (process.env.GEMINI_API_KEY) {
    return {
      provider: 'gemini',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, ''),
      apiKey: process.env.GEMINI_API_KEY,
      models: overrideModel ? [overrideModel, 'gemini-2.5-flash'] : ['gemini-2.5-flash', 'gemini-2.0-flash'],
      supportsVision: true,
      minIntervalMs: 800,
      timeoutMs: 60_000,
    };
  }
  if (process.env.OLLAMA_BASE_URL) {
    const model = overrideModel || (process.env.OLLAMA_MODEL || 'qwen2.5:3b').trim();
    return {
      provider: 'ollama',
      baseURL: process.env.OLLAMA_BASE_URL.replace(/\/+$/, ''),
      apiKey: 'ollama',
      models: [model],
      supportsVision: false,
      minIntervalMs: 100,
      timeoutMs: 180_000,
    };
  }

  throw new LlmCredentialBlockerError(
    'No cloud LLM provider available: GitHub Models (models.github.ai) was retired on July 30, 2026, and neither a BYOK secret (OPENAI_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, QA_LLM_API_KEY) nor a cloud-runner Ollama endpoint (OLLAMA_BASE_URL) is configured.',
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
      supportsVision: this.config.supportsVision,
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
    const waitMs = Math.max(0, this.config.minIntervalMs - elapsed);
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
    let stripImage = !this.config.supportsVision || !imageBase64Jpeg;
    let promptText = userText;
    let lastError = null;
    const effectiveMaxTokens = this.config.provider === 'ollama' ? Math.min(maxTokens, 2000) : maxTokens;
    const effectiveTemp = this.config.provider === 'ollama' ? 0.1 : temperature;

    for (let attempt = 0; attempt < 5; attempt++) {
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
        temperature: effectiveTemp,
        max_tokens: effectiveMaxTokens,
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
          signal: AbortSignal.timeout(this.config.timeoutMs || 60_000),
        });
        bodyText = await res.text();
      } catch (err) {
        lastError = err;
        await sleep(2500 + attempt * 1500);
        continue;
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.status === 200 && (!contentType.includes('json') && (bodyText.trim() === 'OK' || bodyText.trim().startsWith('<')))) {
        throw new LlmCredentialBlockerError(
          `LLM endpoint ${endpoint} returned non-JSON HTTP 200 (${contentType || 'unknown'}): "${bodyText.trim().slice(0, 80)}". Endpoint appears retired or unconfigured.`,
          { status: 200, provider: this.config.provider, detail: bodyText.slice(0, 200) },
        );
      }

      if (res.status === 401 || res.status === 403) {
        throw new LlmCredentialBlockerError(
          `LLM endpoint returned HTTP ${res.status} (${this.config.provider}, model=${model}). Check repository LLM API secret.`,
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
        const backoffMs = Number.isFinite(retryHeader) && retryHeader > 0
          ? Math.min(60_000, Math.round(retryHeader * 1000))
          : Math.min(30_000, 3000 * (attempt + 1));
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
        promptText = `${promptText}\n\nIMPORTANT: Return ONLY ONE valid JSON object (${parseErr.message}).`;
        stripImage = true;
      }
    }

    throw lastError || new Error('LLM request failed after retries');
  }
}

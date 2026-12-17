import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

function buildProvider() {
  const overrideModel = (process.env.QA_LLM_MODEL || '').trim();
  if (process.env.QA_LLM_API_KEY && process.env.QA_LLM_BASE_URL) {
    const provider = createOpenAICompatible({
      name: 'custom',
      baseURL: process.env.QA_LLM_BASE_URL.replace(/\/+$/, ''),
      apiKey: process.env.QA_LLM_API_KEY,
      supportsStructuredOutputs: true,
    });
    return provider(overrideModel || 'gpt-4.1-mini');
  }
  if (process.env.OPENAI_API_KEY) {
    const provider = createOpenAICompatible({
      name: 'openai',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      apiKey: process.env.OPENAI_API_KEY,
      supportsStructuredOutputs: true,
    });
    return provider(overrideModel || 'gpt-4.1-mini');
  }
  if (process.env.OPENROUTER_API_KEY) {
    const provider = createOpenAICompatible({
      name: 'openrouter',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, ''),
      apiKey: process.env.OPENROUTER_API_KEY,
      supportsStructuredOutputs: true,
    });
    return provider(overrideModel || 'openai/gpt-4.1-mini');
  }
  if (process.env.GEMINI_API_KEY) {
    const provider = createOpenAICompatible({
      name: 'gemini',
      baseURL: (process.env.QA_LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/+$/, ''),
      apiKey: process.env.GEMINI_API_KEY,
      supportsStructuredOutputs: true,
    });
    return provider(overrideModel || 'gemini-2.5-flash');
  }
  const provider = createOpenAICompatible({
    name: 'unconfigured',
    baseURL: 'http://127.0.0.1:0/v1',
    apiKey: 'missing',
    supportsStructuredOutputs: false,
  });
  return provider('unconfigured');
}

export default {
  targets: [
    {
      name: 'web',
      engine: web({
        browser: 'chromium',
        viewport: { width: 1440, height: 900 },
      }),
      app: {
        url: process.env.TARGET_URL || 'http://127.0.0.1:4173',
      },
    },
  ],
  agents: {
    default: {
      model: buildProvider(),
    },
  },
} satisfies E2EConfig;

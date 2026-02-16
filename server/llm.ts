import OpenAI from "openai";

type LlmMode = "openai" | "hybrid" | "ollama";

const rawMode = (process.env.LLM_MODE || "openai").toLowerCase();
const llmMode: LlmMode = rawMode === "hybrid" || rawMode === "ollama" ? rawMode : "openai";

const OPENAI_MODEL_MAIN = process.env.OPENAI_MODEL_MAIN || "gpt-5";
const OPENAI_MODEL_BACKGROUND = process.env.OPENAI_MODEL_BACKGROUND || "gpt-5-mini";
const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "qwen2.5:7b-instruct";
const OLLAMA_TIMEOUT_MS = parseInt(process.env.OLLAMA_TIMEOUT_MS || "20000", 10);

const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;

function shouldUseOllamaForBackground() {
  return llmMode === "hybrid" || llmMode === "ollama";
}

async function callOpenAiText(prompt: string, maxTokens: number): Promise<string> {
  if (!openai) {
    throw new Error("OPENAI_API_KEY is missing");
  }
  const completion = await openai.chat.completions.create({
    model: OPENAI_MODEL_BACKGROUND,
    messages: [{ role: "user", content: prompt }],
    max_completion_tokens: maxTokens,
  });
  return completion.choices[0]?.message?.content?.trim() || "";
}

async function callOllamaText(prompt: string, maxTokens: number): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OLLAMA_TIMEOUT_MS);
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        messages: [{ role: "user", content: prompt }],
        options: {
          num_predict: maxTokens,
        },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Ollama HTTP ${response.status}`);
    }

    const data = await response.json() as { message?: { content?: string } };
    return data.message?.content?.trim() || "";
  } finally {
    clearTimeout(timeout);
  }
}

export function getMainChatModel(): string {
  return OPENAI_MODEL_MAIN;
}

export async function generateBackgroundText(prompt: string, maxTokens: number): Promise<string> {
  const preferOllama = shouldUseOllamaForBackground();

  if (preferOllama) {
    try {
      const output = await callOllamaText(prompt, maxTokens);
      if (output) return output;
    } catch (err: any) {
      console.error("LLM router: Ollama failed, fallback to OpenAI:", err?.message || err);
    }

    if (llmMode === "ollama") {
      return "";
    }
  }

  try {
    return await callOpenAiText(prompt, maxTokens);
  } catch (err: any) {
    console.error("LLM router: OpenAI background call failed:", err?.message || err);
    return "";
  }
}


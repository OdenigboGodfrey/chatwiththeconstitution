import { Mastra } from '@mastra/core';
import { AGENT_ID } from './../shared/enums/agentid.enums';
import { ragOllamaAgent } from './agents/rag-ollama.agent';
import { ragOpenAIAgent } from './agents/rag-openai.agent';
import { ragCloudFareWorkedAIAgent } from './agents/rag-cloudfare-worker-ai.agent';

export const mastra = new Mastra({
  agents: {
    [AGENT_ID.OLLAMA_RAG_AGENT]: ragOllamaAgent,
    [AGENT_ID.OPENAI_RAG_AGENT]: ragOpenAIAgent,
    [AGENT_ID.CLOUDFLARE_RAG_AGENT]: ragCloudFareWorkedAIAgent,
  },
  backgroundTasks: {
    enabled: true,
    defaultTimeoutMs: 600_000, // set timeout to 10 minutes
    waitTimeoutMs: 120_000,
  },
});

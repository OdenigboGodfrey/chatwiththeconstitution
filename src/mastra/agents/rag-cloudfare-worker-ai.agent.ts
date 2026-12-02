/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { Agent } from '@mastra/core/agent';
import { AGENT_ID } from '../../shared/enums/agentid.enums';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { RAG_PROMPT } from './prompt';
import { TOOL_ID } from 'src/shared/enums/toolid.enums';
import { vectorQueryTool } from '../tools/rag.tools';
import { duckduckgoSearchTool } from '../tools/search.tool';

const model = createOpenAICompatible({
  name: 'cloudflare',
  baseURL: process.env.LLM_HOST + `${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`,
  apiKey: process.env.CLOUDFLARE_API_TOKEN!,
  fetch: async (url, init) => {
    // Intercept the outgoing JSON body in createOpenAICompatible and normalize messages so every message has a string content before it hits Cloudflare
    if (init?.body && typeof init.body === 'string') {
      const body = JSON.parse(init.body);
      if (Array.isArray(body.messages)) {
        body.messages = body.messages.map((msg: any) => {
          if (Array.isArray(msg.content)) {
            msg.content = msg.content
              .map((part: any) =>
                typeof part === 'string' ? part : (part.text ?? ''),
              )
              .join('\n');
          }
          if (msg.content === null || msg.content === undefined) {
            msg.content = '';
          }
          return msg;
        });
      }
      init = { ...init, body: JSON.stringify(body) };
    }
    return fetch(url, init);
  },
});

export const ragCloudFareWorkedAIAgent = new Agent({
  id: AGENT_ID.CLOUDFLARE_RAG_AGENT,
  name: 'Nigerian Constitution AI RAG Agent Using a Remote LLM',
  description:
    'RAG Agent for Nigerian Constitution with access to a query tool for database vector searches and a DuckDuckGo search tool for up-to-date information.',
  instructions: RAG_PROMPT,
  model: model(process.env.LARGE_LANGUAGE_MODEL!),
  tools: {
    [TOOL_ID.RAG_TOOL]: vectorQueryTool,
    [TOOL_ID.SEARCH_TOOL]: duckduckgoSearchTool,
  },
});

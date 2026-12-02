/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { MDocument } from '@mastra/rag';
import { EmbeddingModel, embedMany } from 'ai';
import { createOllama } from 'ollama-ai-provider-v2';
import { pipeline } from '@huggingface/transformers';
import { ResponseDTO } from 'src/shared/dtos/response.dto';
import { RESPONSE_CODE } from 'src/shared/enums/response-code.enum';
import { EmbeddingProcessResponseDTO } from '../dtos/embedding-process-response.dto';
import { pgVector } from 'src/database/pgvector';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

// Load the model only once per Node.js process.
let miniLmPromise: Promise<any> | null = null;

const getMiniLmModel = async () => {
  if (!miniLmPromise) {
    miniLmPromise = pipeline(
      'feature-extraction',
      'Xenova/all-MiniLM-L6-v2',
    ).catch((error) => {
      miniLmPromise = null;
      throw error;
    });
  }

  return miniLmPromise;
};

const generateMiniLmEmbedding = async (text: string): Promise<number[]> => {
  const extractor = await getMiniLmModel();

  const output = await extractor(text, {
    pooling: 'mean',
    normalize: true,
  });

  const embedding = output.tolist()[0] as number[];

  if (embedding.length !== 384) {
    throw new Error(`Expected 384 dimensions, received ${embedding.length}`);
  }

  return embedding;
};

export const handleEmbedding = async (
  text: string,
  nimInputType: 'passage' | 'query' = 'passage',
): Promise<ResponseDTO<EmbeddingProcessResponseDTO>> => {
  const response = new ResponseDTO<EmbeddingProcessResponseDTO>();

  try {
    void nimInputType;

    const useOllama = process.env.USE_OLLAMA === 'true';

    let model: EmbeddingModel;

    if (process.env.USE_OLLAMA === 'true') {
      const provider = createOllama({
        baseURL: process.env.LLM_HOST!,
      });

      model = provider.embedding(process.env.EMBEDDING_MODEL!);
    } else {
      // Cloudflare Workers AI
      const provider = createOpenAICompatible({
        name: 'cloudflare',
        baseURL: `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`,
        apiKey: process.env.CLOUDFLARE_API_TOKEN!,
      });

      model = provider.embeddingModel(
        process.env.EMBEDDING_MODEL || '@cf/baai/bge-small-en-v1.5',
      );
    }

    // Clean up text content
    let cleanedText = text
      .replace(/(\.{2,}|_{2,}|-{2,}|…+)/g, ' ')
      .replace(/[;:,]{2,}/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();

    cleanedText = cleanedText.replace(/\.{2,}/g, ' ');

    const lines = cleanedText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    cleanedText = lines.join(' ');

    const doc = MDocument.fromText(cleanedText);

    // 1. Initial chunking
    const initialChunks = await doc.chunk({
      strategy: 'recursive',
      maxSize: 400,
      overlap: 40,
    });

    const finalChunks: typeof initialChunks = [];
    const MAX_CHARACTER_LIMIT = 400;

    for (const chunk of initialChunks) {
      if (chunk.text.length > MAX_CHARACTER_LIMIT) {
        let startIndex = 0;

        while (startIndex < chunk.text.length) {
          const subText = chunk.text.substring(startIndex, startIndex + 400);

          const subDoc = MDocument.fromText(subText);

          const subChunk = (
            await subDoc.chunk({
              strategy: 'recursive',
              maxSize: 400,
            })
          )[0];

          if (subChunk) {
            finalChunks.push(subChunk);
          }

          startIndex += 360;
        }
      } else {
        if (chunk.text.trim().length > 0) {
          finalChunks.push(chunk);
        }
      }
    }

    // 2. Extract texts
    const chunkTexts = finalChunks.map((c) => c.text);
    const allEmbeddings: number[][] = [];

    // 3. Generate embeddings one chunk at a time
    for (let i = 0; i < chunkTexts.length; i++) {
      const currentChunkText = chunkTexts[i];

      try {
        if (useOllama) {
          const { embeddings } = await embedMany({
            values: [currentChunkText],
            model: model,
          });

          allEmbeddings.push(...embeddings);
        } else {
          const embedding = await generateMiniLmEmbedding(currentChunkText);

          allEmbeddings.push(embedding);
        }
      } catch (embeddingError) {
        console.error(`Error embedding chunk index ${i}:`, currentChunkText);

        throw embeddingError;
      }
    }

    response.code = RESPONSE_CODE._200;
    response.data = {
      embeddings: allEmbeddings,
      chunks: finalChunks,
    };

    response.message = 'Embedding processed successfully';
  } catch (e) {
    console.log(e);
    response.code = RESPONSE_CODE._500;
    response.message = 'Something went wrong, Please try again later';
  }

  return response;
};

//'chatwiththe-constitution'
export const insertEmbedding = async (
  indexName: string,
  embeddingPayload: EmbeddingProcessResponseDTO,
  documentType: string,
) => {
  const response = new ResponseDTO();
  try {
    // 1. Pass the raw embeddings array (number[][]) directly to vectors
    // 2. Map the metadata array so that index-for-index matches the chunks
    const upsertResponse = await pgVector.upsert({
      indexName: indexName,
      vectors: embeddingPayload.embeddings,
      metadata: embeddingPayload.chunks.map((chunk) => ({
        text: chunk.text,
        document_type: documentType,
        createdAt: new Date().toISOString(),
      })),
    });

    response.code = RESPONSE_CODE._200;
    response.message = 'Embedding inserted successfully';
    response.data = upsertResponse;
  } catch (e) {
    console.log(e);
    response.code = RESPONSE_CODE._500;
    response.message =
      'Something went wrong while inserting embedding, Please try again later';
  }
  return response;
};

export const queryVectorEmbeddings = async (
  indexName: string,
  query: string,
) => {
  const response = new ResponseDTO<string>();
  try {
    const embeddingResponse = await handleEmbedding(query, 'query');
    if (!embeddingResponse.status) {
      response.code = embeddingResponse.code;
      response.message = embeddingResponse.message;
      return response;
    }

    const { embeddings } = embeddingResponse.data;
    // Extract the first vector from the batch and convert number[][] -> number[]
    const singleGeneratedVector = embeddings[0];

    if (!singleGeneratedVector) {
      response.code = RESPONSE_CODE._500;
      response.message = 'No embeddings generated for the query string.';
      return response;
    }

    const queryResponse = await pgVector.query({
      indexName: indexName,
      queryVector: singleGeneratedVector,
      topK: 10,
    });
    response.code = RESPONSE_CODE._200;
    response.message = 'Embedding query successful';
    response.data = queryResponse
      .map((r) => {
        if (r && r.metadata && r.metadata.text) {
          // data was retrieved
          return r.metadata.text as string;
        }
      })
      .join('\n\n');
  } catch (e) {
    console.log(e);
    response.code = RESPONSE_CODE._500;
    response.message = 'Something went wrong while querying embedding';
  }
  return response;
};

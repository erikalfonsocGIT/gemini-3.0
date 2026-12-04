'use strict';

const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const http = require('http');
const https = require('https');

const app = express();

const PORT = process.env.PORT || 3000;
const GOOGLE_TARGET = 'https://generativelanguage.googleapis.com';
const FIXED_MODEL = 'gemini-3.8-flash';

// Keep connections alive. The proxy does not parse or rebuild request bodies.
const httpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 10000,
  maxSockets: 20
});

const httpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 10000,
  maxSockets: 20
});

app.disable('x-powered-by');

app.get('/', (_req, res) => {
  res.status(200).type('text/plain').send(
    `Gemini direct proxy ready. Fixed model: ${FIXED_MODEL}`
  );
});

app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    fixed_model: FIXED_MODEL,
    mode: 'direct-google-gemini-native',
    retries: 0
  });
});

// Diagnóstico sin generación de contenido.
// Solo consulta los metadatos de Gemini 3.8 Flash.
app.get('/check-google-model', async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      status: 'error',
      message: 'Falta GEMINI_API_KEY en Render'
    });
  }

  try {
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash',
      {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey
        },
        signal: AbortSignal.timeout(20000)
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        status: 'google_error',
        http_status: response.status,
        google_response: data
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Google reconoce la clave y el modelo',
      model: data.name,
      displayName: data.displayName,
      inputTokenLimit: data.inputTokenLimit,
      outputTokenLimit: data.outputTokenLimit,
      supportedGenerationMethods:
        data.supportedGenerationMethods
    });

  } catch (error) {
    return res.status(502).json({
      status: 'connection_error',
      message: error.message
    });
  }
});


// Accept only the two generation operations for the one fixed model.
// No /models listing, model discovery, model metadata lookup, or fallback.
app.use((req, res, next) => {
  const match = req.path.match(
    /^\/v1beta\/models\/([^/:]+):(generateContent|streamGenerateContent)$/
  );

  if (req.method !== 'POST' || !match) {
    return res.status(404).json({
      error: {
        message: 'Endpoint not enabled. This proxy accepts only direct generation requests.',
        fixed_model: FIXED_MODEL
      }
    });
  }

  console.log(`[IN] ${new Date().toISOString()} ${req.method} ${req.path}`);

  const requestedModel = decodeURIComponent(match[1]);

  if (requestedModel !== FIXED_MODEL) {
    return res.status(404).json({
      error: {
        message: 'This proxy is pinned to one model.',
        allowed_model: FIXED_MODEL
      }
    });
  }

  // Rebuild the path explicitly with the fixed model. Keep the query string
  // (for example alt=sse used by streaming).
  req.url = req.url.replace(
    /^\/v1beta\/models\/[^/:]+:/,
    `/v1beta/models/${FIXED_MODEL}:`
  );

  // Gemini API keys may arrive from Chatbox as x-goog-api-key or Bearer.
  const googleKey = req.headers['x-goog-api-key'] ||
    (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();

  if (!googleKey) {
    return res.status(401).json({
      error: {
        message: 'Missing Gemini API key. Set your Google AI Studio key in Chatbox.'
      }
    });
  }

  req.geminiApiKey = googleKey;
  next();
});

const geminiProxy = createProxyMiddleware({
  target: GOOGLE_TARGET,
  changeOrigin: true,
  secure: true,
  agent: httpsAgent,
  proxyTimeout: 600000,
  timeout: 600000,
  pathRewrite: (path) => path,
  on: {
    proxyReq: (proxyReq, req) => {
      // Send the key to Google using its documented API-key header.
      proxyReq.setHeader('x-goog-api-key', req.geminiApiKey);
      proxyReq.removeHeader('authorization');
      proxyReq.removeHeader('x-api-key');
    },

    proxyRes: (proxyRes, req) => {
      const status = proxyRes.statusCode;
      if (status && status >= 400) {
        console.error(
          `[Google response] ${status} ${req.method} ${req.path}`
        );
      }
    },

    error: (err, req, res) => {
      console.error(
        `[Proxy transport error] ${req.method} ${req.path}: ${err.message}`
      );

      if (!res.headersSent) {
        res.status(502).json({
          error: {
            message: 'Transport error while connecting to Google Gemini.',
            type: 'proxy_transport_error'
          }
        });
      } else {
        res.end();
      }
    }
  }
});

app.use('/', geminiProxy);

const server = http.createServer(app);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Gemini direct proxy listening on ${PORT}`);
  console.log(`Pinned model: ${FIXED_MODEL}`);
  console.log('Automatic retries: disabled');
});

server.timeout = 600000;
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

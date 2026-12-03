
const express = require('express');
const { createProxyMiddleware } = require('http-proxy-middleware');
const http = require('http');
const https = require('https');

const app = express();

// Keep-Alive para reutilizar conexiones.
const httpAgent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 10000
});

const httpsAgent = new https.Agent({
    keepAlive: true,
    keepAliveMsecs: 10000
});

// Comprobación del servidor.
app.get('/', (req, res) => {
    res.status(200).send(
        'Servidor Adaptador Gemini activo y funcionando en Render'
    );
});

// Proxy transparente hacia Google Gemini.
app.use('/', createProxyMiddleware({
    target: 'https://generativelanguage.googleapis.com',

    changeOrigin: true,
    secure: true,

    agent: httpsAgent,

    proxyTimeout: 120000,
    timeout: 120000,

    // Conserva las rutas originales de Chatbox.
    pathRewrite: (path) => path,

    on: {
        proxyReq: (proxyReq, req, res) => {

            // Primera posibilidad: Chatbox envía x-goog-api-key.
            let apiKey = req.headers['x-goog-api-key'];

            // Segunda posibilidad: Chatbox envía Authorization Bearer.
            if (!apiKey && req.headers.authorization) {
                apiKey = req.headers.authorization
                    .replace(/^Bearer\s+/i, '')
                    .trim();
            }

            // Google recibe la clave mediante su cabecera nativa.
            if (apiKey) {
                proxyReq.setHeader('x-goog-api-key', apiKey);
            }

            // Evita transmitir la cabecera de autenticación alternativa.
            proxyReq.removeHeader('authorization');
        },

        error: (err, req, res) => {
            console.error(
                'Error de red/timeout en el Proxy:',
                err.message
            );

            if (!res.headersSent) {
                res.writeHead(502, {
                    'Content-Type': 'application/json'
                });

                res.end(JSON.stringify({
                    error: {
                        message: 'Error de conexión con Google Gemini',
                        type: 'proxy_error'
                    }
                }));
            } else {
                res.end();
            }
        }
    }
}));

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Adaptador Gemini iniciado en puerto ${PORT}`);
});

// Timeouts del servidor Node.js.
server.timeout = 180000;
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

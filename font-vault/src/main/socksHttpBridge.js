const http = require("http");
const net = require("net");
const { SocksClient } = require("socks");

/**
 * Starts a local unauthenticated HTTP/CONNECT proxy on 127.0.0.1:<ephemeral>
 * that tunnels traffic through an authenticated SOCKS5 proxy.
 * Needed because Chromium does not support SOCKS5 username/password auth natively.
 */
function createSocks5HttpBridge(socksCfg, onProxyError) {
    return new Promise((resolve, reject) => {
        let reportedError = false;
        const reportErr = (err) => {
            if (!reportedError && onProxyError) {
                reportedError = true;
                onProxyError(err);
            }
        };

        const server = http.createServer((req, res) => {
            // Plain HTTP fallback
            try {
                const targetUrl = new URL(req.url);
                const port = Number(targetUrl.port) || 80;
                SocksClient.createConnection({
                    proxy: {
                        host: socksCfg.host,
                        port: Number(socksCfg.port),
                        type: 5,
                        userId: socksCfg.username || undefined,
                        password: socksCfg.password || undefined,
                    },
                    command: "connect",
                    timeout: 12000,
                    destination: { host: targetUrl.hostname, port },
                })
                    .then(({ socket }) => {
                        const headers = { ...req.headers };
                        delete headers["proxy-connection"];
                        const headerLines = Object.entries(headers)
                            .map(([k, v]) => `${k}: ${v}`)
                            .join("\r\n");
                        const pathPart = targetUrl.pathname + targetUrl.search;
                        socket.write(`${req.method} ${pathPart} HTTP/1.1\r\n${headerLines}\r\n\r\n`);
                        req.pipe(socket);
                        socket.pipe(res.socket);
                        socket.on("error", () => res.end());
                    })
                    .catch((err) => {
                        reportErr(err);
                        res.writeHead(502, { "Content-Type": "text/plain" });
                        res.end("SOCKS5 Proxy Error: " + err.message);
                    });
            } catch (err) {
                res.writeHead(400);
                res.end(err.message);
            }
        });

        server.on("connect", (req, clientSocket, head) => {
            const [host, portStr] = (req.url || "").split(":");
            const port = Number(portStr) || 443;

            SocksClient.createConnection({
                proxy: {
                    host: socksCfg.host,
                    port: Number(socksCfg.port),
                    type: 5,
                    userId: socksCfg.username || undefined,
                    password: socksCfg.password || undefined,
                },
                command: "connect",
                timeout: 12000,
                destination: { host, port },
            })
                .then(({ socket: remoteSocket }) => {
                    clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: ArabicFontVault\r\n\r\n");
                    if (head && head.length) remoteSocket.write(head);
                    remoteSocket.pipe(clientSocket);
                    clientSocket.pipe(remoteSocket);

                    remoteSocket.on("error", () => clientSocket.destroy());
                    clientSocket.on("error", () => remoteSocket.destroy());
                })
                .catch((err) => {
                    reportErr(err);
                    try {
                        clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
                        clientSocket.destroy();
                    } catch {}
                });
        });

        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            resolve({
                port: addr.port,
                close: () => {
                    try {
                        server.close();
                    } catch {}
                },
            });
        });
    });
}

module.exports = {
    createSocks5HttpBridge,
};

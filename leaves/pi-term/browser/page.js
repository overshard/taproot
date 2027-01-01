#!/usr/bin/env bun
//
// page.js
//
// The page in front of KasmVNC, on the page_port in settings. There's no login, since
// only this machine can reach it, so it refuses any request a website could have
// made. Another site's page sends its own Origin, and one that points its name at
// this machine sends its own Host.

import { connect, createServer } from "node:net";

const PORT = Number(process.env.PAGE_PORT);
const VIEWER = Number(process.env.VIEWER_PORT);
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const LOGIN = "Basic " + Buffer.from(`${process.env.OWNER}:${process.env.VIEWER_PASSWORD}`).toString("base64");

function answer(socket, status, extra = "", body = "") {
	socket.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\n` +
		`Cache-Control: no-store\r\nConnection: close\r\n${extra}\r\n${body}`);
}

// The viewer reads its settings from the address. Seamless clipboard is on by
// default and sends whatever was last copied on Windows to Brave.
function settings(path, agent) {
	const url = new URL(path, "http://localhost");
	if (url.pathname !== "/") return "";
	const wanted = { clipboard_seamless: "false" };
	if (/Android|Mobile/.test(agent)) wanted.virtual_keyboard_visible = "true";
	const missing = Object.entries(wanted).filter(([name]) => !url.searchParams.has(name));
	for (const [name, value] of missing) url.searchParams.set(name, value);
	return missing.length ? "/" + url.search : "";
}

function handle(socket, head, rest) {
	const [request, ...lines] = head.split("\r\n");
	const [method, path] = request.split(" ");
	const headers = lines.map((l) => [l.slice(0, l.indexOf(":")).trim().toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]);
	const all = (name) => headers.filter(([n]) => n === name).map(([, v]) => v);
	const get = (name) => all(name)[0] || "";

	if (all("host").length !== 1 || !HOSTS.includes(get("host"))) return answer(socket, "403 Forbidden", "", "wrong host\n");
	if (all("origin").some((o) => o !== `http://${get("host")}`)) return answer(socket, "403 Forbidden", "", "wrong origin\n");
	// Stops another site from showing the viewer in a frame and catching clicks.
	if (["cross-site", "same-site"].includes(get("sec-fetch-site")) && get("sec-fetch-dest") !== "document") {
		return answer(socket, "403 Forbidden", "", "cross site request refused\n");
	}
	if (!["GET", "HEAD"].includes(method) || !path?.startsWith("/")) return answer(socket, "405 Method Not Allowed");
	const to = settings(path, get("user-agent"));
	if (to) return answer(socket, "303 See Other", `Location: ${to}\r\n`);

	// One request per connection, so every request gets the checks above.
	const upgrade = get("upgrade").toLowerCase() === "websocket";
	const drop = ["cookie", "authorization", "connection", "content-length", "transfer-encoding"];
	const kept = headers.filter(([n]) => !drop.includes(n)).map(([n, v]) => `${n}: ${v}`);
	const viewer = connect(VIEWER, "127.0.0.1", () => {
		viewer.write([request, ...kept, `authorization: ${LOGIN}`, `connection: ${upgrade ? "Upgrade" : "close"}`, "", ""].join("\r\n"));
		if (upgrade) {
			if (rest.length) viewer.write(rest);
			socket.pipe(viewer);
			socket.resume();
		}
		viewer.pipe(socket);
	});
	viewer.setNoDelay(true);
	viewer.on("error", () => socket.destroy());
	viewer.on("close", () => socket.end());
	socket.on("close", () => viewer.destroy());
}

createServer((socket) => {
	socket.setNoDelay(true);
	socket.on("error", () => socket.destroy());
	let seen = Buffer.alloc(0);
	socket.on("data", function read(chunk) {
		seen = Buffer.concat([seen, chunk]);
		const end = seen.indexOf("\r\n\r\n");
		if (end < 0) {
			if (seen.length > 65536) socket.destroy();
			return;
		}
		socket.off("data", read);
		socket.pause();
		handle(socket, seen.subarray(0, end).toString("latin1"), seen.subarray(end + 4));
	});
// Docker brings the connection in from outside the container's localhost, and only
// opens it on the desktop's.
}).listen(PORT, "0.0.0.0");

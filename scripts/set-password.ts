import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hashPassword } from "../src/web/auth.ts";

// Sets the web panel password: asks for it twice (hidden), stores ONLY its scrypt hash in .env
// as WEB_PASSWORD_HASH. Run it on the tower, in a real terminal: `npm run password`.

const ENV = ".env";

function ask(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error("needs a real terminal (run it on the tower, not through a pipe)"));
      return;
    }
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    let value = "";
    const onData = (buf: Buffer): void => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          process.stdout.write("\n");
          process.exit(1); // Ctrl+C
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    process.stdin.on("data", onData);
  });
}

const first = await ask("Contraseña nueva del panel (no se ve al escribir): ");
if (first.length < 12) {
  console.error("Demasiado corta: usa al menos 12 caracteres (mejor una frase de varias palabras).");
  process.exit(1);
}
const second = await ask("Repítela: ");
if (first !== second) {
  console.error("No coinciden. No he cambiado nada.");
  process.exit(1);
}

const line = `WEB_PASSWORD_HASH=${hashPassword(first)}`;
const current = existsSync(ENV) ? readFileSync(ENV, "utf8") : "";
const next = /^WEB_PASSWORD_HASH=.*$/m.test(current)
  ? current.replace(/^WEB_PASSWORD_HASH=.*$/m, line)
  : `${current.trimEnd()}\n${line}\n`;
writeFileSync(ENV, next, { mode: 0o600 });
console.log("Hecho: guardada solo la huella (hash) en .env. Reinicia el panel: systemctl --user restart memecoin-web");

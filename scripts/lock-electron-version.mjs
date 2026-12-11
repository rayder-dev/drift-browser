let text = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) text += chunk;
try {
  console.log(JSON.parse(text).packages["node_modules/electron"].version);
} catch {
  console.log("");
}

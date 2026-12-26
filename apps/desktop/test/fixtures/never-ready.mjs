process.stdout.write(`pid=${process.pid}\n`)
setInterval(() => {}, 1_000)
process.on("disconnect", () => process.exit(0))

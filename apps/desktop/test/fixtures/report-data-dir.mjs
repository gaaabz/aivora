process.send?.({
  type: "failed",
  message: `data-dir=${process.env.AIVORA_DATA_DIR ?? "unset"} documents-dir=${process.env.AIVORA_DOCUMENTS_DIR ?? "unset"}`,
})

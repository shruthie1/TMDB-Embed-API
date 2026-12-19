'use strict';
const MAX_BYTES = 1024 * 1024;
async function discard(response) {
    if (response.body?.cancel) await response.body.cancel().catch(() => {});
    else response.body?.destroy?.();
}
async function boundedText(response, signal) {
    if (signal?.aborted) { await discard(response); throw signal.reason; }
    const chunks = [];
    let length = 0;
    if (response.body?.[Symbol.asyncIterator]) {
        // Breaking/throwing closes the iterator and cancels the underlying body.
        for await (const chunk of response.body) {
            if (signal?.aborted) throw signal.reason;
            const bytes = Buffer.from(chunk);
            length += bytes.length;
            if (length > MAX_BYTES) throw new Error('MultiMovies response size limit');
            chunks.push(bytes);
        }
        return Buffer.concat(chunks, length).toString('utf8');
    }
    // In-memory adapters/fixtures; production HTTP responses always stream.
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('MultiMovies response size limit');
    return text;
}
module.exports = { boundedText, discard, MAX_BYTES };

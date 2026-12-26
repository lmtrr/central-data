package dev.centraldata.sidecar.handlers

import org.apache.hadoop.conf.Configuration
import org.apache.parquet.bytes.BytesInput
import org.apache.parquet.compression.CompressionCodecFactory
import org.apache.parquet.compression.CompressionCodecFactory.BytesInputDecompressor
import org.apache.parquet.hadoop.metadata.CompressionCodecName
import org.apache.parquet.hadoop.metadata.ParquetMetadata
import org.apache.parquet.hadoop.util.HadoopCodecs
import org.brotli.dec.BrotliInputStream
import java.io.DataInputStream
import java.nio.ByteBuffer

/** Parquet looks for a Brotli class that Hadoop does not have. This factory adds one. */
internal class ParquetCodecs(configuration: Configuration) : CompressionCodecFactory {
    private val standard = HadoopCodecs.newFactory(configuration, 0)

    override fun getCompressor(codec: CompressionCodecName): CompressionCodecFactory.BytesInputCompressor =
        standard.getCompressor(codec)

    override fun getDecompressor(codec: CompressionCodecName): BytesInputDecompressor =
        if (codec == CompressionCodecName.BROTLI) BrotliDecompressor else standard.getDecompressor(codec)

    override fun release() = standard.release()
}

/** Parquet reports a missing codec only as a value that it cannot read. */
internal fun refuseUnknownCodec(footer: ParquetMetadata) {
    val usesLzo = footer.blocks.any { block -> block.columns.any { it.codec == CompressionCodecName.LZO } }
    if (usesLzo) throw RuntimeException("The file has the codec LZO. The app cannot read this codec.")
}

private object BrotliDecompressor : BytesInputDecompressor {
    override fun decompress(bytes: BytesInput, uncompressedSize: Int): BytesInput =
        BytesInput.from(content(bytes, uncompressedSize))

    override fun decompress(input: ByteBuffer, compressedSize: Int, output: ByteBuffer, uncompressedSize: Int) {
        val compressed = input.slice().limit(compressedSize)
        output.put(content(BytesInput.from(compressed), uncompressedSize))
        input.position(input.position() + compressedSize)
    }

    override fun release() = Unit

    private fun content(bytes: BytesInput, uncompressedSize: Int): ByteArray {
        val content = ByteArray(uncompressedSize)
        DataInputStream(BrotliInputStream(bytes.toInputStream())).use { it.readFully(content) }
        return content
    }
}

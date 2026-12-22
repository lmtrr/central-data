package dev.centraldata.sidecar.handlers

import com.google.protobuf.CodedInputStream
import com.google.protobuf.DescriptorProtos.FileDescriptorProto
import com.google.protobuf.Descriptors.Descriptor
import com.google.protobuf.Descriptors.FileDescriptor
import com.google.protobuf.DynamicMessage
import com.google.protobuf.util.JsonFormat
import com.squareup.wire.schema.CoreLoader
import com.squareup.wire.schema.ErrorCollector
import com.squareup.wire.schema.Linker
import com.squareup.wire.schema.Loader
import com.squareup.wire.schema.Location
import com.squareup.wire.schema.ProtoFile
import com.squareup.wire.schema.internal.SchemaEncoder
import com.squareup.wire.schema.internal.parser.ProtoParser

private const val MAIN_FILE = "central-data-message.proto"

/** Decodes the messages of one `.proto` file. The keys of the imports are their paths in the file. */
internal class ProtobufSchema(text: String, imports: Map<String, String>) {
    private val file: FileDescriptor
    private val printer: JsonFormat.Printer

    init {
        val errors = ErrorCollector()
        val schema = Linker(ImportLoader(imports), errors, permitPackageCycles = true, loadExhaustively = true)
            .link(listOf(protoFile(MAIN_FILE, text)))
        errors.throwIfNonEmpty()
        val encoder = SchemaEncoder(schema)
        val built = mutableMapOf<String, FileDescriptor>()
        fun build(path: String): FileDescriptor = built.getOrPut(path) {
            val source = requireNotNull(schema.protoFile(path)) { "The registry has no file for the import $path" }
            val descriptor = FileDescriptorProto.parseFrom(encoder.encode(source).toByteArray())
            FileDescriptor.buildFrom(descriptor, descriptor.dependencyList.map(::build).toTypedArray())
        }
        file = build(MAIN_FILE)
        val types = JsonFormat.TypeRegistry.newBuilder().add(built.values.flatMap { it.messageTypes }).build()
        printer = JsonFormat.printer().usingTypeRegistry(types).preservingProtoFieldNames().omittingInsignificantWhitespace()
    }

    fun json(body: ByteArray): String {
        val input = CodedInputStream.newInstance(body)
        val type = messageType(input)
        return printer.print(DynamicMessage.parseFrom(type, input))
    }

    // The message starts with the position of its type in the file. Nested types have one number for each level.
    private fun messageType(input: CodedInputStream): Descriptor {
        val levels = input.readSInt32()
        if (levels == 0) return file.messageTypes.first()
        val path = generateSequence { input.readSInt32() }.take(levels).toList()
        return path.drop(1).fold(file.messageTypes[path.first()]) { type, index -> type.nestedTypes[index] }
    }
}

/** Wire has the files of Google, for example the timestamp. The registry does not list them. */
private class ImportLoader(private val imports: Map<String, String>) : Loader {
    override fun load(path: String): ProtoFile = imports[path]?.let { protoFile(path, it) } ?: CoreLoader.load(path)

    override fun withErrors(errors: ErrorCollector): Loader = this
}

private fun protoFile(path: String, text: String): ProtoFile = ProtoFile.get(ProtoParser.parse(Location.get(path), text))

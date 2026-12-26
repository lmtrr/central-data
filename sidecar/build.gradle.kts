plugins {
    kotlin("jvm") version "2.4.21"
    application
}

repositories {
    mavenCentral()
}

// The AWS clients use the Apache HTTP client. Netty is only for the asynchronous clients.
configurations.configureEach {
    exclude(group = "software.amazon.awssdk", module = "netty-nio-client")
}

dependencies {
    implementation("com.fasterxml.jackson.core:jackson-databind:2.22.4")
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin:2.22.4")
    // Jackson brings an older version, which cannot read the classes of this compiler.
    runtimeOnly(kotlin("reflect"))
    implementation("org.jetbrains:annotations:26.1.0")
    implementation("org.slf4j:slf4j-api:2.0.20")
    implementation("ch.qos.logback:logback-classic:1.5.38")

    implementation("org.apache.parquet:parquet-hadoop:1.18.2")
    implementation("org.apache.avro:avro:1.12.2")
    // Avro and Parquet need these two only for files with the codecs XZ and Brotli.
    runtimeOnly("org.tukaani:xz:1.13")
    implementation("org.brotli:dec:0.1.2")
    implementation("org.apache.orc:orc-core:2.3.1")
    implementation("org.apache.hive:hive-storage-api:4.1.0")
    implementation("org.apache.commons:commons-csv:1.14.1")
    implementation("commons-io:commons-io:2.22.0")
    // Only the Thrift API is in use. The other packages are for the metastore server, and many of them have known faults.
    implementation("org.apache.hive:hive-standalone-metastore-common:4.1.0") { isTransitive = false }
    implementation("org.apache.thrift:libthrift:0.25.0") { isTransitive = false }
    // The Thrift client of Hive extends a class of this library.
    implementation("org.apache.thrift:libfb303:0.9.3") { isTransitive = false }
    // Version 4 does not work with brokers before 2.1, for example the Kafka of HDP 3.
    implementation("org.apache.kafka:kafka-clients:3.9.2")
    implementation("com.google.protobuf:protobuf-java-util:3.25.5")
    // The two libraries are only for the generation of source code.
    implementation("com.squareup.wire:wire-schema-jvm:7.2.2") {
        exclude(group = "com.palantir.javapoet")
        exclude(group = "com.squareup", module = "kotlinpoet")
        exclude(group = "com.squareup", module = "kotlinpoet-jvm")
    }
    implementation("software.amazon.awssdk:s3:2.29.52")
    implementation("software.amazon.awssdk:glue:2.29.52")
    implementation("software.amazon.awssdk:emr:2.29.52")
    implementation("software.amazon.awssdk:apache-client:2.29.52")
    // The default credential chain loads these modules by name for SSO and role profiles.
    runtimeOnly("software.amazon.awssdk:sso:2.29.52")
    runtimeOnly("software.amazon.awssdk:ssooidc:2.29.52")
    runtimeOnly("software.amazon.awssdk:sts:2.29.52")
    // The JDK HTTP client replaces Netty, which is large and is not in use.
    implementation("com.azure:azure-storage-blob:12.37.3") {
        exclude(group = "com.azure", module = "azure-core-http-netty")
    }
    implementation("com.azure:azure-core-http-jdk-httpclient:1.4.0")
    // Only the SFTP client is in use. The ssh program does the encryption, so the crypto libraries are not necessary.
    implementation("com.hierynomus:sshj:0.50.0") {
        exclude(group = "org.bouncycastle")
        exclude(group = "com.hierynomus", module = "asn-one")
    }
    implementation("org.jsoup:jsoup:1.24.1")

    constraints {
        implementation("org.xerial.snappy:snappy-java:1.1.10.13") { because("older versions have known faults") }
        implementation("io.airlift:aircompressor:2.0.3") { because("older versions have known faults") }
        implementation("at.yawk.lz4:lz4-java:1.16.0") { because("older versions have known faults") }
        implementation("org.apache.commons:commons-lang3:3.20.0") { because("older versions have known faults") }
        implementation("com.google.guava:guava:33.8.0-android") { because("older versions have known faults") }
    }

    testImplementation("org.junit.jupiter:junit-jupiter:5.11.4")
    testImplementation("org.apache.parquet:parquet-avro:1.18.2")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher:1.11.4")
    testImplementation("org.eclipse.jetty.websocket:jetty-websocket-jetty-server:12.0.41")
}

kotlin {
    compilerOptions {
        allWarningsAsErrors.set(true)
    }
}

// The test servers read variables that these checks report as not used.
tasks.compileKotlin {
    compilerOptions.extraWarnings.set(true)
}

application {
    mainClass.set("dev.centraldata.sidecar.MainKt")
}

tasks.test {
    useJUnitPlatform()
    // Each test class starts its own servers on free ports, so the classes can run at the same time.
    maxParallelForks = (Runtime.getRuntime().availableProcessors() / 2).coerceIn(1, 4)
    systemProperty("golden.update", System.getProperty("golden.update") ?: "false")
    // The CI log is the only place that shows why a test fails there.
    testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
}

val fatJar = tasks.register<Jar>("fatJar") {
    archiveBaseName.set("central-data-sidecar")
    archiveClassifier.set("all")
    manifest {
        attributes("Main-Class" to "dev.centraldata.sidecar.MainKt")
    }
    isZip64 = true
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
    from(configurations.runtimeClasspath.get().map { if (it.isDirectory) it else zipTree(it) }) {
        // Java does not start a jar that has the signature of a different jar.
        exclude("META-INF/*.SF", "META-INF/*.RSA", "META-INF/*.DSA")
    }
    with(tasks.jar.get() as Jar)
}

tasks.build { dependsOn(fatJar) }

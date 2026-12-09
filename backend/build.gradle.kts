import org.gradle.api.tasks.compile.JavaCompile
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm") version "2.5.0"
    kotlin("plugin.serialization") version "2.5.0"
    application
    jacoco
    checkstyle
}

group = "com.sheetspace"
version = "0.1.0"

repositories {
    mavenCentral()
}

jacoco {
    toolVersion = "0.8.16"
}

checkstyle {
    toolVersion = "14.5.0"
}

dependencies {
    implementation("org.graalvm.polyglot:polyglot:25.6.5.1")
    runtimeOnly("org.graalvm.polyglot:js-community:25.6.5.1")
    implementation("io.ktor:ktor-server-core-jvm:3.6.2")
    implementation("io.ktor:ktor-server-netty-jvm:3.6.2")
    implementation("io.ktor:ktor-server-content-negotiation-jvm:3.6.2")
    implementation("io.ktor:ktor-serialization-kotlinx-json-jvm:3.6.2")
    implementation("org.flywaydb:flyway-core:13.13.0")
    implementation("org.flywaydb:flyway-database-nc-sqlite:13.13.0")
    implementation("org.xerial:sqlite-jdbc:3.55.0.0")

    testImplementation(kotlin("test"))
    testImplementation("io.ktor:ktor-server-test-host-jvm:3.6.2")
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_21)
    }
}

tasks.withType<JavaCompile>().configureEach {
    options.release.set(21)
}

application {
    mainClass.set("com.sheetspace.MainKt")
}

sourceSets.test {
    resources.srcDir(file("../test-fixtures"))
}

val checkCalculation = tasks.register<Exec>("checkCalculation") {
    commandLine("node", "../frontend/node_modules/typescript-native/bin/tsc", "--project", "src/main/typescript/tsconfig.json")
}

val bundleCalculation = tasks.register<Exec>("bundleCalculation") {
    dependsOn(checkCalculation)
    inputs.dir("../frontend/src/calculation")
    inputs.dir("../frontend/src/workbook")
    inputs.file("../frontend/tsconfig.json")
    inputs.file("../frontend/package-lock.json")
    inputs.dir("src/main/typescript")
    val output = layout.buildDirectory.file("generated-resources/calculation/record-admission.js")
    outputs.file(output)
    commandLine("../frontend/node_modules/esbuild/bin/esbuild", "src/main/typescript/recordAdmission.ts",
        "--bundle", "--format=iife", "--global-name=RecordAdmission", "--platform=neutral", "--target=es2022",
        "--tsconfig=../frontend/tsconfig.json", "--outfile=${output.get().asFile}")
}

val frontendResources = layout.buildDirectory.dir("frontend-resources")
val copyFrontendDist = tasks.register<Sync>("copyFrontendDist") {
    from("../frontend/dist")
    into(frontendResources.map { it.dir("static") })
}

sourceSets.main {
    resources.srcDir(layout.buildDirectory.dir("generated-resources"))
    resources.srcDir(frontendResources)
}
tasks.processResources { dependsOn(bundleCalculation, copyFrontendDist) }

tasks.test {
    useJUnitPlatform()
    finalizedBy(tasks.jacocoTestReport)
}

val coverageClassFilter = listOf(
    "**/MainKt.class",
    "**/*$*"
)

tasks.jacocoTestReport {
    reports {
        html.required.set(true)
        xml.required.set(true)
        csv.required.set(true)
    }
    classDirectories.setFrom(
        files(classDirectories.files.map { fileTree(it) { exclude(coverageClassFilter) } })
    )
}

tasks.jacocoTestCoverageVerification {
    dependsOn(tasks.test)
    classDirectories.setFrom(
        files(classDirectories.files.map { fileTree(it) { exclude(coverageClassFilter) } })
    )
    violationRules {
        rule {
            element = "BUNDLE"
            listOf(
                "INSTRUCTION",
                "BRANCH",
                "LINE",
                "METHOD",
                "CLASS",
            ).forEach { counter ->
                limit {
                    this.counter = counter
                    minimum = "0.95".toBigDecimal()
                }
            }
        }
    }
}

tasks.named<Checkstyle>("checkstyleMain") {
    source("src/main/kotlin")
    classpath = files()
}

tasks.named<Checkstyle>("checkstyleTest") {
    source("src/test/kotlin")
    classpath = files()
}

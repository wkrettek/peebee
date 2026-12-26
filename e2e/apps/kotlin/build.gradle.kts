plugins { kotlin("jvm") version "2.4.20"; application }
repositories { mavenCentral() }
dependencies { implementation("org.jellyfin.sdk:jellyfin-core-jvm:1.9.4"); implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2"); implementation("org.slf4j:slf4j-simple:2.0.17") }
application { mainClass.set("MainKt") }
sourceSets { main { kotlin.srcDir("."); kotlin.include("Main.kt") } }
layout.buildDirectory.set(File(System.getenv("KT_BUILD") ?: "build"))

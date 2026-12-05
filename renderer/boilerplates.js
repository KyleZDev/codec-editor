"use strict";

// Typing "!" alone on a line offers a starter file for the current language (HTML is handled in app.js).
// Snippet syntax: ${1:text} is a placeholder, $0 is the final cursor; a literal "$" is written as \$.
const BOILERPLATES = (() => {
    const lines = (...l) => l.join("\n");
    const one = (name, body) => [ [ name, body ] ];
    const cssBase = lines("* {", "    margin: 0;", "    padding: 0;", "    box-sizing: border-box;", "}", "", "body {", "    font-family: ${1:Arial, sans-serif};", "    $0", "}");
    const sql = one("SQL table", lines("CREATE TABLE ${1:users} (", "    id INTEGER PRIMARY KEY,", "    ${2:name} VARCHAR(100) NOT NULL,", "    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP", ");", "", "SELECT * FROM ${1:users};", "$0"));
    const js = [ [ "JavaScript file", lines('"use strict";', "", "function main() {", "    $0", "}", "", "main();") ], [ "Node.js HTTP server", lines('const http = require("node:http");', "", "const server = http.createServer((req, res) => {", '    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });', '    res.end("${1:<h1>Hello</h1>}");', "});", "", "server.listen(${2:3000}, () => console.log(\"http://localhost:${2:3000}\"));", "$0") ] ];
    const c = one("C program", lines("#include <stdio.h>", "#include <stdlib.h>", "", "int main(int argc, char *argv[]) {", "    $0", "    return 0;", "}"));
    const lua = one("Lua script", lines("local function main()", "    $0", "end", "", "main()"));
    return {
        php: [
            [ "PHP + HTML page", lines("<?php", "\\$title = \"${1:Document}\";", "?>", "<!DOCTYPE html>", '<html lang="${2:pt-BR}">', "<head>", '    <meta charset="UTF-8">', '    <meta name="viewport" content="width=device-width, initial-scale=1.0">', "    <title><?= htmlspecialchars(\\$title) ?></title>", "</head>", "<body>", "    $0", "</body>", "</html>") ],
            [ "PHP script", lines("<?php", "", "declare(strict_types=1);", "", "$0") ],
            [ "PHP class", lines("<?php", "", "declare(strict_types=1);", "", "class ${1:Name}", "{", "    public function __construct()", "    {", "        $0", "    }", "}") ]
        ],
        javascript: js,
        typescript: one("TypeScript file", lines("function main(): void {", "    $0", "}", "", "main();")),
        css: one("CSS base", cssBase),
        scss: one("SCSS base", lines("\\$primary: ${2:#2563eb};", "", cssBase)),
        less: one("Less base", lines("@primary: ${2:#2563eb};", "", cssBase)),
        python: one("Python script", lines("#!/usr/bin/env python3", '"""${1:Description}."""', "", "", "def main() -> None:", "    $0", "", "", 'if __name__ == "__main__":', "    main()")),
        java: one("Java class", lines("public class ${1:Main} {", "    public static void main(String[] args) {", "        $0", "    }", "}")),
        c: c,
        cpp: one("C++ program", lines("#include <iostream>", "#include <string>", "#include <vector>", "", "int main() {", "    $0", "    return 0;", "}")),
        csharp: one("C# program", lines("using System;", "", "namespace ${1:App};", "", "internal class Program", "{", "    static void Main(string[] args)", "    {", "        $0", "    }", "}")),
        go: one("Go program", lines("package main", "", 'import "fmt"', "", "func main() {", '\tfmt.Println("${1:Hello}")', "\t$0", "}")),
        rust: one("Rust program", lines("fn main() {", '    println!("${1:Hello}");', "    $0", "}")),
        ruby: one("Ruby script", lines("#!/usr/bin/env ruby", "# frozen_string_literal: true", "", "def main", "  $0", "end", "", "main if __FILE__ == \\$PROGRAM_NAME")),
        kotlin: one("Kotlin program", lines("fun main(args: Array<String>) {", "    $0", "}")),
        swift: one("Swift program", lines("import Foundation", "", "$0")),
        dart: one("Dart program", lines("void main(List<String> args) {", "  $0", "}")),
        scala: one("Scala program", lines("object ${1:Main} {", "  def main(args: Array[String]): Unit = {", "    $0", "  }", "}")),
        shell: one("Bash script", lines("#!/usr/bin/env bash", "set -euo pipefail", "", "$0")),
        powershell: one("PowerShell script", lines("[CmdletBinding()]", "param(", "    [string]\\$${1:Name}", ")", "", "\\$ErrorActionPreference = 'Stop'", "", "$0")),
        bat: one("Batch script", lines("@echo off", "setlocal", "", "$0", "", "endlocal")),
        lua: lua,
        luau: one("Luau script", lines("--!strict", "", "$0")),
        perl: one("Perl script", lines("#!/usr/bin/env perl", "use strict;", "use warnings;", "", "$0")),
        r: one("R script", lines("main <- function() {", "  $0", "}", "", "main()")),
        julia: one("Julia script", lines("function main()", "    $0", "end", "", "main()")),
        elixir: one("Elixir module", lines("defmodule ${1:Main} do", "  def run do", "    $0", "  end", "end")),
        clojure: one("Clojure namespace", lines("(ns ${1:app.core})", "", "(defn -main [& args]", "  $0)")),
        fsharp: one("F# program", lines("[<EntryPoint>]", "let main argv =", "    $0", "    0")),
        vb: one("Visual Basic program", lines("Imports System", "", "Module Program", "    Sub Main(args As String())", "        $0", "    End Sub", "End Module")),
        zig: one("Zig program", lines('const std = @import("std");', "", "pub fn main() void {", "    $0", "}")),
        nim: one("Nim program", lines("proc main() =", "  $0", "", "when isMainModule:", "  main()")),
        sql: sql,
        mysql: sql,
        pgsql: sql,
        xml: one("XML document", lines('<?xml version="1.0" encoding="UTF-8"?>', "<${1:root}>", "    $0", "</${1:root}>")),
        json: one("JSON object", lines("{", '    "${1:name}": "${2:value}"$0', "}")),
        yaml: one("YAML document", lines("---", "${1:name}: ${2:value}", "$0")),
        toml: one("TOML file", lines("[${1:package}]", 'name = "${2:app}"', "$0")),
        markdown: one("README", lines("# ${1:Title}", "", "${2:Description}", "", "## Usage", "", "$0")),
        ink: one("Ink story", lines("-> ${1:start}", "", "=== ${1:start} ===", "${2:Once upon a time...}", "* [${3:Continue}] $0", "    -> END")),
        apacheconf: one(".htaccess base", lines("Options -Indexes", "", "<IfModule mod_rewrite.c>", "    RewriteEngine On", "    RewriteCond %{REQUEST_FILENAME} !-f", "    RewriteCond %{REQUEST_FILENAME} !-d", "    RewriteRule ^ ${1:index.php} [L]", "</IfModule>", "$0")),
        dockerfile: one("Dockerfile", lines("FROM ${1:node:22-alpine}", "WORKDIR /app", "COPY . .", 'CMD ["${2:node}", "${3:index.js}"]', "$0"))
    };
})();

function registerBoilerplates() {
    for (const [language, templates] of Object.entries(BOILERPLATES)) {
        monaco.languages.registerCompletionItemProvider(language, {
            triggerCharacters: [ "!" ],
            provideCompletionItems(model, position) {
                const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
                const match = before.match(/^(\s*)!$/);
                if (!match) return {
                    suggestions: []
                };
                const range = new monaco.Range(position.lineNumber, match[1].length + 1, position.lineNumber, position.column);
                return {
                    suggestions: templates.map(([name, body], i) => ({
                        label: `!  ${name}`,
                        filterText: "!",
                        detail: "Starter template",
                        documentation: body.replace(/\$\{\d+:([^}]*)\}/g, "$1").replace(/\$0/g, "").replace(/\\\$/g, "$"),
                        kind: monaco.languages.CompletionItemKind.Snippet,
                        insertText: body,
                        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                        range: range,
                        preselect: i === 0,
                        sortText: `!${i}`
                    }))
                };
            }
        });
    }
}

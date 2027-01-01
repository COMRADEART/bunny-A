import SwiftUI

/// Formulas as models write them (LaTeX), drawn with the system's own fonts. What is not understood stays as it was written.
indirect enum MathNode: Equatable {
    case row([MathNode])
    /// `letter`: a variable, set in italics.
    case text(String, letter: Bool)
    case fraction(MathNode, MathNode)
    case root(MathNode?, MathNode)
    case script(MathNode, sub: MathNode?, sup: MathNode?)
    /// A sum or a limit: what belongs to it stands above and below in a formula of its own line.
    case big(String, sub: MathNode?, sup: MathNode?)
    case fence(String, MathNode, String)
    case table([[MathNode]])
    case accent(MathNode, String)
}

struct MathParser {
    private struct Unknown: Error {}
    private let source: [Character]
    private var at = 0
    private var depth = 0

    static func parse(_ text: String) -> MathNode? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.count <= 4_000 else { return nil }
        var parser = MathParser(source: Array(text))
        guard let node = try? parser.lines(), parser.at == parser.source.count else { return nil }
        return node
    }
    private init(source: [Character]) { self.source = source }

    static let symbols: [String: String] = [
        "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ϵ", "varepsilon": "ε", "zeta": "ζ", "eta": "η", "theta": "θ", "vartheta": "ϑ",
        "iota": "ι", "kappa": "κ", "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ", "pi": "π", "rho": "ρ", "sigma": "σ", "tau": "τ", "upsilon": "υ", "phi": "ϕ",
        "varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω", "Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π", "Sigma": "Σ",
        "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω", "cdot": " · ", "times": " × ", "div": " ÷ ", "pm": " ± ", "mp": " ∓ ", "ast": " ∗ ", "star": " ⋆ ", "circ": "∘",
        "bullet": "•", "oplus": " ⊕ ", "otimes": " ⊗ ", "leq": " ≤ ", "le": " ≤ ", "geq": " ≥ ", "ge": " ≥ ", "neq": " ≠ ", "ne": " ≠ ", "approx": " ≈ ",
        "equiv": " ≡ ", "sim": " ∼ ", "simeq": " ≃ ", "cong": " ≅ ", "propto": " ∝ ", "ll": " ≪ ", "gg": " ≫ ", "to": " → ", "rightarrow": " → ",
        "leftarrow": " ← ", "leftrightarrow": " ↔ ", "Rightarrow": " ⇒ ", "Leftarrow": " ⇐ ", "Leftrightarrow": " ⇔ ", "implies": " ⟹ ", "iff": " ⟺ ",
        "mapsto": " ↦ ", "longrightarrow": " ⟶ ", "uparrow": "↑", "downarrow": "↓", "in": " ∈ ", "notin": " ∉ ", "ni": " ∋ ", "subset": " ⊂ ", "subseteq": " ⊆ ",
        "supset": " ⊃ ", "supseteq": " ⊇ ", "cup": " ∪ ", "cap": " ∩ ", "setminus": " ∖ ", "emptyset": "∅", "varnothing": "∅", "forall": "∀", "exists": "∃",
        "neg": "¬", "lnot": "¬", "land": " ∧ ", "wedge": " ∧ ", "lor": " ∨ ", "vee": " ∨ ", "infty": "∞", "partial": "∂", "nabla": "∇", "hbar": "ℏ", "ell": "ℓ",
        "Re": "ℜ", "Im": "ℑ", "aleph": "ℵ", "angle": "∠", "perp": " ⊥ ", "parallel": " ∥ ", "mid": " | ", "triangle": "△", "degree": "°", "prime": "′",
        "ldots": "…", "dots": "…", "cdots": "⋯", "vdots": "⋮", "ddots": "⋱", "therefore": "∴ ", "because": "∵ ", "langle": "⟨", "rangle": "⟩",
        "lfloor": "⌊", "rfloor": "⌋", "lceil": "⌈", "rceil": "⌉", "lvert": "|", "rvert": "|", "vert": "|", "lVert": "‖", "rVert": "‖", "Vert": "‖", "|": "‖",
        "{": "{", "}": "}", "%": "%", "$": "$", "&": "&", "#": "#", "_": "_", ",": "\u{2009}", ":": "\u{2005}", ";": "\u{2005}", "!": "", " ": " ",
        "quad": "\u{2003}", "qquad": "\u{2003}\u{2003}", "lbrace": "{", "rbrace": "}", "checkmark": "✓", "square": "□", "blacksquare": "■",
    ]
    private static let bigs: [String: String] = ["sum": "∑", "prod": "∏", "coprod": "∐", "int": "∫", "iint": "∬", "iiint": "∭", "oint": "∮", "bigcup": "⋃", "bigcap": "⋂",
        "lim": "lim", "max": "max", "min": "min", "sup": "sup", "inf": "inf", "limsup": "lim sup", "liminf": "lim inf", "argmax": "arg max", "argmin": "arg min"]
    private static let names: Set<String> = ["sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "lg", "exp", "det", "dim", "ker", "gcd", "deg", "arg", "Pr", "hom"]
    private static let accents: [String: String] = ["hat": "^", "widehat": "^", "bar": "‾", "overline": "‾", "vec": "→", "overrightarrow": "→", "tilde": "~", "widetilde": "~", "dot": "˙", "ddot": "¨"]
    private static let doubles: [Character: String] = ["R": "ℝ", "N": "ℕ", "Z": "ℤ", "Q": "ℚ", "C": "ℂ", "P": "ℙ", "E": "𝔼", "F": "𝔽", "H": "ℍ", "1": "𝟙"]
    /// Say how large something is drawn; the drawing here decides that itself.
    private static let silent: Set<String> = ["displaystyle", "textstyle", "scriptstyle", "limits", "nolimits", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "nonumber", "notag"]

    private mutating func lines() throws -> MathNode {
        let rows = try table(until: nil)
        return rows.count == 1 && rows[0].count == 1 ? rows[0][0] : .table(rows)
    }

    /// Rows divided by `\\`, cells by `&`, up to `\end{…}` or the end of the text.
    private mutating func table(until name: String?) throws -> [[MathNode]] {
        var rows: [[MathNode]] = [[]]
        while true {
            rows[rows.count - 1].append(try row())
            if at < source.count, source[at] == "&" { at += 1; continue }
            if take("\\\\") { if peek == "[" { _ = try optional() }; rows.append([]); continue }
            guard let name else { break }
            guard take("\\end{\(name)}") else { throw Unknown() }
            break
        }
        if rows.count > 1, rows.last == [.row([])] { rows.removeLast() }
        return rows
    }

    private var peek: Character? { at < source.count ? source[at] : nil }
    private mutating func take(_ word: String) -> Bool {
        let want = Array(word)
        guard at + want.count <= source.count, Array(source[at..<(at + want.count)]) == want else { return false }
        at += want.count
        return true
    }
    private mutating func skipSpace() { while let c = peek, c.isWhitespace { at += 1 } }

    /// Up to something that closes it: `}`, `&`, `\\`, `\right` or `\end`.
    private mutating func row() throws -> MathNode {
        depth += 1
        defer { depth -= 1 }
        guard depth < 40 else { throw Unknown() }
        var parts: [MathNode] = []
        while true {
            skipSpace()
            guard let c = peek, c != "}", c != "&" else { break }
            if c == "\\" {
                let rest = String(source[at..<min(source.count, at + 7)])
                if rest.hasPrefix("\\\\") || rest.hasPrefix("\\end{") || (rest.hasPrefix("\\right") && !(rest.dropFirst(6).first?.isLetter ?? false)) { break }
            }
            guard let atom = try atom() else { continue }
            // A minus in front of a number or after another sign belongs to what follows, without a space.
            if case .text(" − ", _) = atom, Self.signBefore(parts.last) { parts.append(.text("−", letter: false)); continue }
            parts.append(try scripts(atom))
        }
        return parts.count == 1 ? parts[0] : .row(parts)
    }

    private static func signBefore(_ last: MathNode?) -> Bool {
        guard let last else { return true }
        guard case .text(let text, _) = last else { return false }
        return text.hasSuffix(" ") || text.hasSuffix("(")
    }

    private mutating func scripts(_ base: MathNode) throws -> MathNode {
        var sub: MathNode?, sup: MathNode?
        while true {
            skipSpace()
            if peek == "_", sub == nil { at += 1; sub = try argument() }
            else if peek == "^", sup == nil { at += 1; sup = try argument() }
            else if peek == "'" {
                var primes = ""
                while peek == "'" { primes += "′"; at += 1 }
                sup = .text(primes, letter: false)
            } else if peek == "\\", String(source[at..<min(source.count, at + 7)]) == "\\limits" { at += 7 }
            else { break }
        }
        if case .big(let symbol, _, _) = base { return .big(symbol, sub: sub, sup: sup) }
        return sub == nil && sup == nil ? base : .script(base, sub: sub, sup: sup)
    }

    /// One thing: a group in braces, a command or a single character.
    private mutating func argument() throws -> MathNode {
        skipSpace()
        guard let c = peek, c != "}", c != "&", c != "^", c != "_" else { throw Unknown() }
        guard let found = try atom() else { throw Unknown() }
        return found
    }
    private mutating func group() throws -> MathNode {
        guard take("{") else { throw Unknown() }
        let inside = try row()
        guard take("}") else { throw Unknown() }
        return inside
    }
    private mutating func optional() throws -> MathNode? {
        guard let end = source[at...].firstIndex(of: "]") else { throw Unknown() }
        let inside = String(source[(at + 1)..<end])
        at = end + 1
        return MathParser.parse(inside)
    }
    private mutating func words() throws -> String {
        skipSpace()
        guard take("{"), let end = source[at...].firstIndex(of: "}") else { throw Unknown() }
        defer { at = end + 1 }
        let inside = String(source[at..<end])
        guard !inside.contains("\\"), !inside.contains("{") else { throw Unknown() }
        return inside.replacingOccurrences(of: "$", with: "")
    }

    private mutating func atom() throws -> MathNode? {
        guard let c = peek else { throw Unknown() }
        if c == "{" { return try group() }
        if c == "_" || c == "^" { return .row([]) } // a script without a base, as in {}_a
        if c != "\\" {
            at += 1
            if c.isNumber {
                var digits = String(c)
                while let next = peek, next.isNumber || ((next == "." || next == ",") && at + 1 < source.count && source[at + 1].isNumber) { digits.append(next); at += 1 }
                return .text(digits, letter: false)
            }
            switch c {
            case "-": return .text(" − ", letter: false)
            case "+", "=", "<", ">": return .text(" \(c) ", letter: false)
            case "*": return .text(" ∗ ", letter: false)
            case ",": return .text(", ", letter: false)
            case "~": return .text(" ", letter: false)
            case "#", "%", "$": throw Unknown()
            default: return .text(String(c), letter: c.isLetter)
            }
        }
        at += 1
        guard let first = peek else { throw Unknown() }
        var name = String(first)
        at += 1
        if first.isLetter, first.isASCII { while let next = peek, next.isLetter, next.isASCII { name.append(next); at += 1 } }
        switch name {
        case "frac", "dfrac", "tfrac", "cfrac": return .fraction(try argument(), try argument())
        case "binom", "dbinom": return .fence("(", .table([[try argument()], [try argument()]]), ")")
        case "sqrt":
            skipSpace()
            let index = peek == "[" ? try optional() : nil
            return .root(index, try argument())
        case "text", "textbf", "textit", "textrm", "mathrm", "operatorname", "mathbf", "boldsymbol", "mathit", "mathsf", "mathtt", "mathcal", "mathscr", "bm":
            let keep = at
            if let plain = try? words() { return .text(plain, letter: false) }
            at = keep
            return try argument()
        case "mathbb":
            let plain = try words()
            return .text(plain.map { Self.doubles[$0] ?? String($0) }.joined(), letter: false)
        case "boxed": return .fence("[", try argument(), "]")
        case "overset", "stackrel": let over = try argument(); return .big(MathInline.plain(try argument()), sub: nil, sup: over)
        case "underset": let under = try argument(); return .big(MathInline.plain(try argument()), sub: under, sup: nil)
        case "underbrace", "overbrace": return try argument()
        case "pmod": return .row([.text(" (mod ", letter: false), try argument(), .text(")", letter: false)])
        case "bmod", "mod": return .text(" mod ", letter: false)
        case "left":
            let open = try fence(), inside = try row()
            guard take("\\right") else { throw Unknown() }
            return .fence(open, inside, try fence())
        case "begin":
            let kind = try words()
            if kind.hasPrefix("array") { _ = try words() }
            let rows = try table(until: kind)
            switch kind {
            case "pmatrix": return .fence("(", .table(rows), ")")
            case "bmatrix": return .fence("[", .table(rows), "]")
            case "vmatrix": return .fence("|", .table(rows), "|")
            case "cases": return .fence("{", .table(rows), "")
            case "matrix", "array", "aligned", "align", "align*", "gathered", "gather", "gather*", "split", "equation", "equation*": return .table(rows)
            default: throw Unknown()
            }
        default:
            if Self.silent.contains(name) { return nil }
            if let symbol = Self.bigs[name] { return .big(symbol, sub: nil, sup: nil) }
            if Self.names.contains(name) { return .text("\(name)\u{2009}", letter: false) }
            if let mark = Self.accents[name] { return .accent(try argument(), mark) }
            if let symbol = Self.symbols[name] { return .text(symbol, letter: false) }
            throw Unknown()
        }
    }

    private mutating func fence() throws -> String {
        skipSpace()
        guard let c = peek else { throw Unknown() }
        at += 1
        if c == "." { return "" }
        if c != "\\" { guard "()[]|/<>".contains(c) else { throw Unknown() }; return c == "<" ? "⟨" : c == ">" ? "⟩" : String(c) }
        var name = ""
        if let next = peek, !next.isLetter { name = String(next); at += 1 } else { while let next = peek, next.isLetter { name.append(next); at += 1 } }
        guard let symbol = Self.symbols[name] else { throw Unknown() }
        return symbol.trimmingCharacters(in: .whitespaces)
    }
}

/// A formula on a line of its own.
struct MathView: View {
    let source: String
    var body: some View {
        if let node = MathParser.parse(source) {
            ScrollView(.horizontal, showsIndicators: false) { MathView.draw(node, 16).padding(.vertical, 4) }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(MathInline.plain(node))
                .contextMenu { Button("Copy formula") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(source, forType: .string) } }
        } else {
            Text(source).font(.system(size: 12.5, design: .monospaced)).foregroundColor(BunnyPalette.text).textSelection(.enabled)
        }
    }

    static func draw(_ node: MathNode, _ size: CGFloat) -> AnyView {
        let small = max(9, size * 0.7)
        switch node {
        case .text(let text, let letter):
            let font = Font.system(size: size, design: .serif)
            return AnyView(Text(text).font(letter ? font.italic() : font).foregroundColor(BunnyPalette.text).fixedSize())
        case .row(let parts):
            return AnyView(HStack(spacing: 0.5) { ForEach(Array(parts.enumerated()), id: \.offset) { draw($0.element, size) } })
        case .fraction(let top, let bottom):
            return AnyView(VStack(spacing: 2) {
                draw(top, size * 0.92)
                Rectangle().fill(BunnyPalette.text).frame(height: 1)
                draw(bottom, size * 0.92)
            }.fixedSize().padding(.horizontal, 2))
        case .root(let index, let body):
            return AnyView(HStack(alignment: .center, spacing: 0) {
                if let index { draw(index, small * 0.9).offset(y: -size * 0.35) }
                RootSign().stroke(BunnyPalette.text, lineWidth: 1.1).frame(width: size * 0.55)
                draw(body, size).padding(.top, 3).padding(.trailing, 2).overlay(alignment: .top) { Rectangle().fill(BunnyPalette.text).frame(height: 1.1) }
            }.fixedSize())
        case .script(let base, let sub, let sup):
            return AnyView(HStack(alignment: .center, spacing: 1) {
                draw(base, size)
                VStack(alignment: .leading, spacing: 0) {
                    if let sup { draw(sup, small) } else { Text(" ").font(.system(size: small)) }
                    Spacer(minLength: 0)
                    if let sub { draw(sub, small) } else { Text(" ").font(.system(size: small)) }
                }
            }.fixedSize())
        case .big(let symbol, let sub, let sup):
            let word = symbol.first?.isLetter == true
            return AnyView(VStack(spacing: 0) {
                // The same height above and below keeps the sign in the middle of the line.
                ZStack { if let sup { draw(sup, small) }; if let sub { draw(sub, small).hidden() } }
                Text(symbol).font(.system(size: word ? size : size * 1.5, design: .serif)).foregroundColor(BunnyPalette.text)
                ZStack { if let sub { draw(sub, small) }; if let sup { draw(sup, small).hidden() } }
            }.fixedSize().padding(.horizontal, 2))
        case .fence(let open, let body, let close):
            return AnyView(HStack(spacing: 2) { side(open, size); draw(body, size); side(close, size) }.fixedSize())
        case .table(let rows):
            return AnyView(Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 6) {
                ForEach(Array(rows.enumerated()), id: \.offset) { line in
                    GridRow { ForEach(Array(line.element.enumerated()), id: \.offset) { draw($0.element, size) } }
                }
            })
        case .accent(let body, let mark):
            return AnyView(draw(body, size).overlay(alignment: .top) { Text(mark).font(.system(size: size * 0.7)).foregroundColor(BunnyPalette.text).offset(y: -size * 0.3) })
        }
    }

    @ViewBuilder private static func side(_ kind: String, _ size: CGFloat) -> some View {
        if ["(", ")", "[", "]", "{", "}", "|"].contains(kind) { FenceSign(kind: kind).stroke(BunnyPalette.text, lineWidth: 1.1).frame(width: kind == "|" ? 3 : size * 0.38) }
        else if !kind.isEmpty { Text(kind).font(.system(size: size * 1.2, design: .serif)).foregroundColor(BunnyPalette.text) }
    }
}

private struct RootSign: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: r.midY + r.height * 0.05))
        p.addLine(to: CGPoint(x: r.minX + r.width * 0.25, y: r.midY))
        p.addLine(to: CGPoint(x: r.minX + r.width * 0.55, y: r.maxY - 1))
        p.addLine(to: CGPoint(x: r.maxX, y: r.minY + 0.5))
        return p
    }
}

private struct FenceSign: Shape {
    let kind: String
    func path(in r: CGRect) -> Path {
        var p = Path()
        // Drawn as the opening one; the closing one is its mirror image.
        let mirrored = [")", "]", "}"].contains(kind), box = r.insetBy(dx: 0.8, dy: 0.8)
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: mirrored ? box.maxX - x * box.width : box.minX + x * box.width, y: box.minY + y * box.height) }
        switch kind {
        case "(", ")":
            p.move(to: at(1, 0)); p.addQuadCurve(to: at(1, 1), control: at(-0.6, 0.5))
        case "[", "]":
            p.move(to: at(1, 0)); p.addLine(to: at(0.2, 0)); p.addLine(to: at(0.2, 1)); p.addLine(to: at(1, 1))
        case "{", "}":
            p.move(to: at(1, 0)); p.addQuadCurve(to: at(0.5, 0.15), control: at(0.5, 0))
            p.addLine(to: at(0.5, 0.4)); p.addQuadCurve(to: at(0, 0.5), control: at(0.5, 0.5))
            p.addQuadCurve(to: at(0.5, 0.6), control: at(0.5, 0.5)); p.addLine(to: at(0.5, 0.85))
            p.addQuadCurve(to: at(1, 1), control: at(0.5, 1))
        default:
            p.move(to: at(0.5, 0)); p.addLine(to: at(0.5, 1))
        }
        return p
    }
}

/// A formula in the middle of a sentence: one line of text with raised and lowered parts.
enum MathInline {
    /// Divides a text into words and formulas. Prices, code and escaped dollar signs are words.
    static func split(_ text: String) -> [(text: String, formula: Bool)] {
        guard text.contains("$") || text.contains("\\(") || text.contains("\\[") else { return [(text, false)] }
        let all = Array(text)
        var out: [(text: String, formula: Bool)] = [], words = "", at = 0
        func find(_ mark: String, from: Int) -> Int? {
            let want = Array(mark)
            guard from + want.count <= all.count else { return nil }
            return (from...(all.count - want.count)).first { i in all[i] == want[0] && (want.count == 1 || all[i + 1] == want[1]) && (want[0] == "\\" || all[i - 1] != "\\") }
        }
        func add(_ formula: String, next: Int) {
            if !words.isEmpty { out.append((words, false)); words = "" }
            out.append((formula, true)); at = next
        }
        while at < all.count {
            let c = all[at], next = at + 1 < all.count ? all[at + 1] : " "
            if c == "`" {
                var ticks = 0
                while at + ticks < all.count, all[at + ticks] == "`" { ticks += 1 }
                var end = at + ticks, run = 0
                while end < all.count, run < ticks { run = all[end] == "`" ? run + 1 : 0; end += 1 }
                let stop = run == ticks ? end : at + ticks
                words += String(all[at..<stop]); at = stop
                continue
            }
            if c == "\\", next == "$" { words += "\\$"; at += 2; continue }
            if c == "\\", next == "(" || next == "[", let end = find(next == "(" ? "\\)" : "\\]", from: at + 2) { add(String(all[(at + 2)..<end]), next: end + 2); continue }
            if c == "$", next == "$", let end = find("$$", from: at + 2), end > at + 2 { add(String(all[(at + 2)..<end]), next: end + 2); continue }
            if c == "$", next != "$", !next.isWhitespace, let end = find("$", from: at + 1), end > at + 1, !all[end - 1].isWhitespace, end + 1 >= all.count || !all[end + 1].isNumber {
                let inside = String(all[(at + 1)..<end])
                let price = next.isNumber && inside.contains(" ") && !inside.contains { "\\^_=+*/<>".contains($0) }
                if !price && !inside.contains("\n\n") { add(inside, next: end + 1); continue }
            }
            words.append(c); at += 1
        }
        if !words.isEmpty { out.append((words, false)) }
        return out
    }

    /// The text with every formula replaced by a sign nobody types, so that Markdown leaves it alone, and the formulas for these signs.
    static func lift(_ text: String) -> (text: String, formulas: [Character: String]) {
        let parts = split(text)
        guard parts.contains(where: \.formula), !text.unicodeScalars.contains(where: { (0xE000...0xF8FF).contains($0.value) }) else { return (text, [:]) }
        var out = "", formulas: [Character: String] = [:]
        for part in parts {
            guard part.formula, formulas.count < 6_000, let sign = Unicode.Scalar(0xE000 + UInt32(formulas.count)) else { out += part.text; continue }
            formulas[Character(sign)] = part.text
            out.append(Character(sign))
        }
        return (out, formulas)
    }

    static func lower(_ text: AttributedString, _ formulas: [Character: String], size: CGFloat) -> AttributedString {
        guard !formulas.isEmpty else { return text }
        var out = AttributedString()
        for run in text.runs {
            var words = AttributedString()
            func flush(_ from: AttributedString.Index, _ to: AttributedString.Index) { words += AttributedString(text[from..<to]) }
            var start = run.range.lowerBound, i = start
            while i < run.range.upperBound {
                let after = text.characters.index(after: i)
                if let source = formulas[text.characters[i]] {
                    flush(start, i)
                    if let node = MathParser.parse(source) { words += attributed(node, size) }
                    else { var raw = AttributedString(source); raw.font = .system(size: size - 0.5, design: .monospaced); words += raw }
                    start = after
                }
                i = after
            }
            flush(start, run.range.upperBound)
            out += words
        }
        return out
    }

    static func attributed(_ node: MathNode, _ size: CGFloat, _ lift: CGFloat = 0) -> AttributedString {
        func piece(_ text: String, letter: Bool = false) -> AttributedString {
            var out = AttributedString(text)
            let font = Font.system(size: size, design: .serif)
            out.font = letter ? font.italic() : font
            if lift != 0 { out.baselineOffset = lift }
            return out
        }
        func grouped(_ node: MathNode) -> AttributedString {
            switch node {
            case .text, .script, .root, .fence: return attributed(node, size, lift)
            default: return piece("(") + attributed(node, size, lift) + piece(")")
            }
        }
        let small = max(8, size * 0.72)
        func marks(_ sub: MathNode?, _ sup: MathNode?) -> AttributedString {
            (sub.map { attributed($0, small, lift - size * 0.2) } ?? AttributedString()) + (sup.map { attributed($0, small, lift + size * 0.38) } ?? AttributedString())
        }
        switch node {
        case .text(let text, let letter): return piece(text, letter: letter)
        case .row(let parts): return parts.reduce(AttributedString()) { $0 + attributed($1, size, lift) }
        case .fraction(let top, let bottom): return grouped(top) + piece("/") + grouped(bottom)
        case .root(let index, let body): return (index.map { attributed($0, small, lift + size * 0.38) } ?? AttributedString()) + piece("√") + grouped(body)
        case .script(let base, let sub, let sup): return attributed(base, size, lift) + marks(sub, sup)
        case .big(let symbol, let sub, let sup): return piece(symbol) + marks(sub, sup) + piece("\u{2009}")
        case .fence(let open, let body, let close): return piece(open) + attributed(body, size, lift) + piece(close)
        case .table(let rows):
            return rows.enumerated().reduce(AttributedString()) { out, line in
                out + (line.offset > 0 ? piece("; ") : AttributedString()) + line.element.enumerated().reduce(AttributedString()) { $0 + ($1.offset > 0 ? piece(" ") : AttributedString()) + attributed($1.element, size, lift) }
            }
        case .accent(let body, let mark):
            let over = ["^": "\u{302}", "‾": "\u{304}", "→": "\u{20D7}", "~": "\u{303}", "˙": "\u{307}", "¨": "\u{308}"][mark] ?? ""
            if case .text(let text, let letter) = body { return piece(text + over, letter: letter) }
            return grouped(body) + piece(over)
        }
    }

    static func plain(_ node: MathNode) -> String {
        switch node {
        case .text(let text, _): return text
        case .row(let parts): return parts.map(plain).joined()
        case .script(let base, let sub, let sup): return plain(base) + (sub.map { "_\(plain($0))" } ?? "") + (sup.map { "^\(plain($0))" } ?? "")
        case .big(let symbol, let sub, let sup): return symbol + (sub.map { " from \(plain($0))" } ?? "") + (sup.map { " to \(plain($0))" } ?? "") + " "
        default: return String(attributed(node, 12).characters)
        }
    }
}

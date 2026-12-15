//! The text literals of a Rust file's production code, for checks about what the product says or
//! names. The file is parsed with `syn`, so test-only code is left out exactly: any item, impl or
//! trait item, field, variant, statement, expression, match arm or struct-literal field marked
//! `#[cfg(test)]` (or `cfg(all(test, …))`), `#[test]` or `#[<runtime>::test]`, and any module or
//! file whose inner attributes say `#![cfg(test)]`. Literals inside macro invocations count;
//! comments and doc comments do not.

use proc_macro2::{Delimiter, Punct, Spacing, TokenStream, TokenTree};
use syn::punctuated::Punctuated;
use syn::visit::{self, Visit};
use syn::{Attribute, Expr, ImplItem, Item, Lit, Meta, Token, TraitItem};

/// What a check needs from one Rust file.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct RustFile {
    /// Whether a requested identifier occurred in this file's production code.
    pub names_identifier: bool,
    /// Each text literal outside test code.
    pub literals: Vec<Literal>,
    /// Modules this file declares as test code, as paths without `.rs` (`src/x/tests` for
    /// `#[cfg(test)] mod tests;` in `src/x.rs`): their files and directories are test code too.
    pub test_modules: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Literal {
    pub line: usize,
    /// The text it stands for, escapes resolved.
    pub value: String,
    /// The literal as the source spells it, quotes and escapes included.
    pub written: String,
}

/// Whether the file at `path` belongs to `module`, one of [`RustFile::test_modules`]: it is the
/// module's own file or lies in its directory (`module/mod.rs` and its submodules).
pub fn in_module(module: &str, path: &str) -> bool {
    path.strip_prefix(module).is_some_and(|rest| rest == ".rs" || rest.starts_with('/'))
}

/// Parses the file at `path` (relative to the repository) with content `text`.
pub fn read(path: &str, text: &str) -> Result<RustFile, String> {
    scan(path, text, None)
}

/// Parses production code and checks it for `identifier` using the same test exclusions.
pub fn read_naming(path: &str, text: &str, identifier: &str) -> Result<RustFile, String> {
    scan(path, text, Some(identifier))
}

fn scan(path: &str, text: &str, identifier: Option<&str>) -> Result<RustFile, String> {
    let file = syn::parse_file(text).map_err(|error| {
        let at = error.span().start();
        format!("{path}:{}:{}: cannot parse as Rust: {error}", at.line, at.column + 1)
    })?;
    let (dir, file_name) = path.rsplit_once('/').unwrap_or(("", path));
    let children = if matches!(file_name, "lib.rs" | "main.rs" | "mod.rs") {
        dir.to_owned()
    } else {
        path.trim_end_matches(".rs").to_owned()
    };
    let mut walker =
        Walker { dir: dir.to_owned(), modules: vec![children], identifier, found: RustFile::default() };
    if !is_test(&file.attrs) {
        walker.visit_file(&file);
    }
    Ok(walker.found)
}

struct Walker<'a> {
    identifier: Option<&'a str>,
    /// The directory of the file, which a top-level `#[path]` is relative to.
    dir: String,
    /// The directory of the module being walked: the file's, then each inline module's.
    modules: Vec<String>,
    found: RustFile,
}

impl Walker<'_> {
    fn module_dir(&self) -> &str {
        self.modules.last().expect("the file's own module is always there")
    }

    fn literal(&mut self, lit: &Lit) {
        let (value, token) = match lit {
            Lit::Str(lit) => (lit.value(), lit.token()),
            Lit::ByteStr(lit) => (String::from_utf8_lossy(&lit.value()).into_owned(), lit.token()),
            Lit::CStr(lit) => (lit.value().to_string_lossy().into_owned(), lit.token()),
            Lit::Char(lit) => (lit.value().to_string(), lit.token()),
            _ => return,
        };
        let line = lit.span().start().line;
        self.found.literals.push(Literal { line, value, written: token.to_string() });
    }

    /// Literals in a macro's or attribute's tokens. Attributes written there (`#[…]`, `#![…]`, and
    /// doc comments, which arrive as `#[doc = "…"]`) are read as attributes.
    fn tokens(&mut self, tokens: TokenStream) {
        let tokens: Vec<TokenTree> = tokens.into_iter().collect();
        let mut i = 0;
        while i < tokens.len() {
            if is_punct(&tokens[i], '#') {
                let body = i + 1 + usize::from(tokens.get(i + 1).is_some_and(|token| is_punct(token, '!')));
                if let Some(TokenTree::Group(group)) = tokens.get(body)
                    && group.delimiter() == Delimiter::Bracket
                {
                    self.attribute(group.stream());
                    i = body + 1;
                    continue;
                }
            }
            match &tokens[i] {
                TokenTree::Literal(literal) => self.literal(&Lit::new(literal.clone())),
                TokenTree::Group(group) => self.tokens(group.stream()),
                TokenTree::Ident(ident) => self.visit_ident(ident),
                TokenTree::Punct(_) => {}
            }
            i += 1;
        }
    }

    /// The inside of an attribute: documentation (`doc = "…"`) holds no literal the product uses,
    /// and `cfg_attr(predicate, attributes…)` is read as its predicate and the attributes it applies.
    fn attribute(&mut self, tokens: TokenStream) {
        let mut parts = tokens.clone().into_iter();
        match (parts.next(), parts.next()) {
            (Some(TokenTree::Ident(name)), _) if name == "doc" => {}
            (Some(TokenTree::Ident(name)), Some(TokenTree::Group(args))) if name == "cfg_attr" => {
                self.cfg_attr(args.stream());
            }
            _ => self.tokens(tokens),
        }
    }

    fn cfg_attr(&mut self, args: TokenStream) {
        let mut entry = TokenStream::new();
        for token in args.into_iter().chain([TokenTree::Punct(Punct::new(',', Spacing::Alone))]) {
            if is_punct(&token, ',') {
                self.attribute(std::mem::take(&mut entry));
            } else {
                entry.extend([token]);
            }
        }
    }
}

fn is_punct(token: &TokenTree, c: char) -> bool {
    matches!(token, TokenTree::Punct(punct) if punct.as_char() == c)
}

impl<'ast> Visit<'ast> for Walker<'_> {
    fn visit_ident(&mut self, ident: &syn::Ident) {
        self.found.names_identifier |= self.identifier.is_some_and(|name| ident == name);
    }

    fn visit_item(&mut self, item: &'ast Item) {
        let test = is_test(item_attrs(item));
        if let Item::Mod(module) = item {
            let explicit = module.attrs.iter().find_map(|attr| match &attr.meta {
                Meta::NameValue(pair) if pair.path.is_ident("path") => match &pair.value {
                    Expr::Lit(syn::ExprLit { lit: Lit::Str(path), .. }) => Some(path.value()),
                    _ => None,
                },
                _ => None,
            });
            // A `#[path]` at the top of a file is relative to the file's directory; inside inline
            // modules it is relative to their directory, as a module without one is.
            let base = if self.modules.len() == 1 { &self.dir } else { self.module_dir() };
            let module_path = match explicit {
                Some(path) => format!("{base}/{}", path.trim_end_matches(".rs")),
                None => format!("{}/{}", self.module_dir(), module.ident),
            };
            if test {
                self.found.test_modules.push(module_path);
            } else if module.content.is_some() {
                self.modules.push(module_path);
                visit::visit_item_mod(self, module);
                self.modules.pop();
            }
            return;
        }
        if !test {
            visit::visit_item(self, item);
        }
    }

    fn visit_impl_item(&mut self, item: &'ast ImplItem) {
        let attrs: &[Attribute] = match item {
            ImplItem::Const(item) => &item.attrs,
            ImplItem::Fn(item) => &item.attrs,
            ImplItem::Type(item) => &item.attrs,
            ImplItem::Macro(item) => &item.attrs,
            _ => &[],
        };
        if !is_test(attrs) {
            visit::visit_impl_item(self, item);
        }
    }

    fn visit_trait_item(&mut self, item: &'ast TraitItem) {
        let attrs: &[Attribute] = match item {
            TraitItem::Const(item) => &item.attrs,
            TraitItem::Fn(item) => &item.attrs,
            TraitItem::Type(item) => &item.attrs,
            TraitItem::Macro(item) => &item.attrs,
            _ => &[],
        };
        if !is_test(attrs) {
            visit::visit_trait_item(self, item);
        }
    }

    fn visit_field(&mut self, field: &'ast syn::Field) {
        if !is_test(&field.attrs) {
            visit::visit_field(self, field);
        }
    }

    fn visit_variant(&mut self, variant: &'ast syn::Variant) {
        if !is_test(&variant.attrs) {
            visit::visit_variant(self, variant);
        }
    }

    fn visit_arm(&mut self, arm: &'ast syn::Arm) {
        if !is_test(&arm.attrs) {
            visit::visit_arm(self, arm);
        }
    }

    fn visit_field_value(&mut self, field: &'ast syn::FieldValue) {
        if !is_test(&field.attrs) {
            visit::visit_field_value(self, field);
        }
    }

    fn visit_local(&mut self, local: &'ast syn::Local) {
        if !is_test(&local.attrs) {
            visit::visit_local(self, local);
        }
    }

    fn visit_stmt_macro(&mut self, stmt: &'ast syn::StmtMacro) {
        if !is_test(&stmt.attrs) {
            visit::visit_stmt_macro(self, stmt);
        }
    }

    fn visit_expr(&mut self, expr: &'ast Expr) {
        if !is_test(expr_attrs(expr)) {
            visit::visit_expr(self, expr);
        }
    }

    fn visit_lit(&mut self, lit: &'ast Lit) {
        self.literal(lit);
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        self.tokens(mac.tokens.clone());
    }

    /// Doc comments are documentation, also when `cfg_attr` applies them; other attributes'
    /// arguments, such as an error message, count.
    fn visit_attribute(&mut self, attr: &'ast Attribute) {
        match &attr.meta {
            Meta::NameValue(pair) if pair.path.is_ident("doc") => {}
            Meta::List(list) if list.path.is_ident("cfg_attr") => self.cfg_attr(list.tokens.clone()),
            Meta::List(list) => self.tokens(list.tokens.clone()),
            _ => visit::visit_attribute(self, attr),
        }
    }
}

/// Whether the attributes make what carries them test code.
fn is_test(attrs: &[Attribute]) -> bool {
    attrs.iter().any(|attr| {
        let path = attr.path();
        if path.segments.last().is_some_and(|last| last.ident == "test") {
            return true;
        }
        path.is_ident("cfg") && attr.parse_args::<Meta>().is_ok_and(|meta| requires_test(&meta))
    })
}

/// `test`, or `all(…)` with `test` among what it requires.
fn requires_test(meta: &Meta) -> bool {
    match meta {
        Meta::Path(path) => path.is_ident("test"),
        Meta::List(list) if list.path.is_ident("all") => list
            .parse_args_with(Punctuated::<Meta, Token![,]>::parse_terminated)
            .is_ok_and(|all| all.iter().any(requires_test)),
        _ => false,
    }
}

fn item_attrs(item: &Item) -> &[Attribute] {
    macro_rules! attrs {
        ($($variant:ident),*) => {
            match item {
                $(Item::$variant(item) => &item.attrs,)*
                _ => &[],
            }
        };
    }
    attrs!(
        Const,
        Enum,
        ExternCrate,
        Fn,
        ForeignMod,
        Impl,
        Macro,
        Mod,
        Static,
        Struct,
        Trait,
        TraitAlias,
        Type,
        Union,
        Use
    )
}

fn expr_attrs(expr: &Expr) -> &[Attribute] {
    macro_rules! attrs {
        ($($variant:ident),*) => {
            match expr {
                $(Expr::$variant(expr) => &expr.attrs,)*
                _ => &[],
            }
        };
    }
    attrs!(
        Array, Assign, Async, Await, Binary, Block, Break, Call, Cast, Closure, Const, Continue, Field,
        ForLoop, Group, If, Index, Infer, Let, Lit, Loop, Macro, Match, MethodCall, Paren, Path, Range,
        RawAddr, Reference, Repeat, Return, Struct, Try, TryBlock, Tuple, Unary, Unsafe, While, Yield
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The literals `read` finds, as (line, value).
    fn literals(text: &str) -> Vec<(usize, String)> {
        read("crates/x/src/lib.rs", text)
            .unwrap()
            .literals
            .into_iter()
            .map(|lit| (lit.line, lit.value))
            .collect()
    }

    fn kept(line: usize) -> Vec<(usize, String)> {
        vec![(line, "kept".to_owned())]
    }

    #[test]
    fn test_only_code_of_every_shape_is_left_out() {
        for (text, line) in [
            // A field, a field without a trailing comma, a variant with braces, a one-line block.
            ("struct F {\n    #[cfg(test)]\n    probe: bool,\n}\nconst A: &str = \"kept\";", 5),
            ("struct F {\n    #[cfg(test)]\n    last: [u8; 1]\n}\nconst A: &str = \"kept\";", 5),
            ("enum E {\n    #[cfg(test)]\n    P { at: u8 },\n    R,\n}\nconst A: &str = \"kept\";", 6),
            ("#[cfg(test)]\nimpl F {}\nconst A: &str = \"kept\";", 3),
            // Headers with commas: a `where` clause and generics over several lines.
            (
                "#[cfg(test)]\nfn n<T>() -> &'static str\nwhere\n    T: Sized,\n{\n    \"x\"\n}\nconst A: &str = \"kept\";",
                8,
            ),
            ("#[cfg(test)]\nfn f<\n    A,\n    B,\n>() {\n    \"x\";\n}\nconst A: &str = \"kept\";", 8),
            // Attributes over several lines, with comments and blank lines after the cfg.
            (
                "#[cfg(test)]\n#[expect(\n    dead_code,\n    reason = \"x\"\n)]\nfn f() {\n    \"x\";\n}\nconst A: &str = \"kept\";",
                9,
            ),
            (
                "#[cfg(test)] // only for tests\n\n// helper\nfn f<\n    A,\n>() {\n    \"x\";\n}\nconst A: &str = \"kept\";",
                9,
            ),
            // An inline module's inner attribute covers that module alone.
            ("mod probes {\n    #![cfg(test)]\n    const B: &str = \"x\";\n}\nconst A: &str = \"kept\";", 5),
            // Statements, arms and struct-literal fields.
            (
                "fn f() {\n    #[cfg(test)]\n    let x = \"x\";\n    #[cfg(test)]\n    g(\"x\");\n    #[cfg(test)]\n    println!(\"x\");\n    g(\"kept\");\n}",
                8,
            ),
            (
                "fn f() {\n    match x {\n        #[cfg(test)]\n        A => \"x\",\n        _ => \"kept\",\n    };\n}",
                5,
            ),
            (
                "fn f() {\n    S {\n        #[cfg(test)]\n        a: \"x\",\n        b: \"kept\",\n    };\n}",
                5,
            ),
            // `#[test]`, a runtime's test attribute and `cfg(all(test, …))`.
            (
                "#[test]\nfn t() { \"x\"; }\n#[tokio::test]\nasync fn u() { \"x\"; }\nconst A: &str = \"kept\";",
                5,
            ),
            (
                "#[cfg(all(unix, test))]\nconst B: &str = \"x\";\n#[cfg(any(test, unix))]\nconst A: &str = \"kept\";",
                4,
            ),
            // Brackets in strings and comments do not matter to a parser.
            (
                "#[cfg(test)]\nfn f() {\n    let _ = r#\"{\"a\": \"}\"}\"#;\n    let _ = '{'; // }\n}\nconst A: &str = \"kept\";",
                6,
            ),
        ] {
            assert_eq!(literals(text), kept(line), "{text}");
        }
    }

    #[test]
    fn literals_in_macros_and_attribute_arguments_count_but_doc_comments_do_not() {
        let text = "/// \"x\"\n#[error(\"kept\")]\nstruct E;\nfn f() {\n    let _ = format!(\"kept {}\", 1);\n    \
                    println!(\"{}\", vec![\"kept\"].len());\n    let _ = b\"kept\";\n    let _ = 'k';\n}";
        assert_eq!(
            literals(text),
            [
                (2, "kept".to_owned()),
                (5, "kept {}".to_owned()),
                (6, "{}".to_owned()),
                (6, "kept".to_owned()),
                (7, "kept".to_owned()),
                (8, "k".to_owned()),
            ]
        );
    }

    #[test]
    fn documentation_in_conditional_attributes_and_macro_bodies_is_not_a_literal() {
        let text = "#[cfg_attr(feature = \"extra\", doc = \"要处理\", error(\"kept\"))]\nstruct Example;\n\
                    macro_rules! m {\n    () => {\n        /// 中文说明\n        #[doc = \"也是文档\"]\n\
                    #[cfg_attr(unix, doc = \"条件文档\")]\n        const X: &str = \"kept\";\n    };\n}\n\
                    fn f() {\n    quote! {\n        //! 内部文档\n        /// 函数说明\n        fn g() -> &'static str { \"kept\" }\n    };\n}";
        assert_eq!(
            literals(text),
            [
                (1, "extra".to_owned()),
                (1, "kept".to_owned()),
                (8, "kept".to_owned()),
                (15, "kept".to_owned())
            ]
        );
    }

    #[test]
    fn a_file_or_module_marked_as_tests_has_no_production_literals() {
        assert_eq!(literals("#![cfg(test)]\nconst A: &str = \"x\";"), []);
        let file = read(
            "crates/x/src/query.rs",
            "#[cfg(test)]\nmod plans;\n#[cfg(test)]\n#[path = \"query/old_tests.rs\"]\nmod old;\n\
             mod inner {\n    #[cfg(test)]\n    mod deep;\n}\n#[cfg(test)]\nmod tests {\n    mod nested;\n}",
        )
        .unwrap();
        assert_eq!(
            file.test_modules,
            [
                "crates/x/src/query/plans",
                "crates/x/src/query/old_tests",
                "crates/x/src/query/inner/deep",
                "crates/x/src/query/tests"
            ]
        );
    }

    /// The Reference's rules: a top-level `#[path]` is relative to the file's directory; inside
    /// inline modules it is relative to their directory, which in a non-mod-rs file `b.rs` starts
    /// with `b/`.
    #[test]
    fn a_path_attribute_resolves_as_rustc_does() {
        let declare = "#[cfg(test)]\n#[path = \"p.rs\"]\nmod p;\n\
                       mod one {\n    #[cfg(test)]\n    #[path = \"q.rs\"]\n    mod q;\n\
                       \n    mod two {\n        #[cfg(test)]\n        #[path = \"r.rs\"]\n        mod r;\n    }\n}";
        for (path, expected) in [
            ("src/a/b.rs", ["src/a/p", "src/a/b/one/q", "src/a/b/one/two/r"]),
            ("src/a/mod.rs", ["src/a/p", "src/a/one/q", "src/a/one/two/r"]),
            ("src/lib.rs", ["src/p", "src/one/q", "src/one/two/r"]),
        ] {
            assert_eq!(read(path, declare).unwrap().test_modules, expected, "{path}");
        }
    }

    #[test]
    fn a_file_that_is_not_rust_is_an_error_with_its_place() {
        let error = read("crates/x/src/lib.rs", "fn f( {").unwrap_err();
        assert!(error.starts_with("crates/x/src/lib.rs:1:"), "{error}");
    }
}

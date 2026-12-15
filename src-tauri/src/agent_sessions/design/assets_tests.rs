use super::*;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\npixels";

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "PRAGMA foreign_keys = ON;
        CREATE TABLE design_boards (id TEXT PRIMARY KEY);
        INSERT INTO design_boards (id) VALUES ('a'), ('b');",
    )
    .unwrap();
    initialize(&db).unwrap();
    db
}

fn add(db: &Connection, board_id: &str, extension: &str, bytes: &[u8]) -> Result<String> {
    import(db, board_id, &prepare(Some(extension), bytes)?)
}

/// The hashes of a new write, once its URLs are well formed.
fn references(html: &str) -> Result<BTreeSet<&str>> {
    check_urls(html).map(|_| hashes(html))
}

fn blob_count(db: &Connection) -> i64 {
    db.query_row("SELECT COUNT(*) FROM design_assets", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn import_checks_extension_and_signature_and_deduplicates() {
    let db = database();
    let reference = add(&db, "a", "PNG", PNG).unwrap();
    let hash = reference.strip_prefix("soreno-asset:").unwrap();
    assert_eq!(hash, format!("{:x}", Sha256::digest(PNG)));
    assert_eq!(add(&db, "b", "png", PNG).unwrap(), reference);
    assert_eq!(blob_count(&db), 1);
    assert_eq!(
        load(&db, "b", hash).unwrap(),
        ("image/png".into(), PNG.to_vec())
    );

    assert_eq!(
        import(&db, "a", &prepare(None, PNG).unwrap()).unwrap(),
        reference
    );
    assert!(prepare(None, b"wOF2data").is_err());
    assert!(prepare(None, b"<html><svg/></html>").is_err());
    let active = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
    assert!(prepare(None, active).is_err());
    assert!(add(&db, "a", "svg", active).is_ok());
    assert!(prepare(Some(""), PNG).is_err());
    assert!(add(&db, "a", "jpg", PNG).is_err());
    assert!(add(&db, "a", "exe", PNG).is_err());
    assert!(add(&db, "a", "svg", b"<html><svg/></html>").is_err());
    assert!(add(&db, "a", "svg", b"<!-- <svg/> -->").is_err());
    assert!(add(&db, "a", "svg", b"<!-- icon -->\n<svg viewBox='0 0 1 1'/>").is_ok());
    assert!(add(&db, "a", "svg", b"<?xml\nversion=\"1.0\"?><svg/>").is_ok());
    assert!(add(&db, "a", "woff2", b"wOF2data").is_ok());
    assert!(add(&db, "a", "ttf", b"wOF2data").is_err());
    assert!(add(&db, "missing", "png", PNG).is_err());
    assert!(add(&db, "a", "png", &vec![0; DESIGN_ASSET_LIMIT + 1]).is_err());
}

#[test]
fn validate_requires_well_formed_references_owned_by_the_board() {
    let db = database();
    let reference = add(&db, "a", "png", PNG).unwrap();
    let html = format!(
        "<img src=\"{reference}\"><div style=\"background:url('{reference}')\"></div><img src=\"data:image/png;base64,AA\">"
    );
    validate(&db, "a", &html).unwrap();
    validate(&db, "a", "<p>no assets</p>").unwrap();
    assert!(validate(&db, "b", &html).is_err());
    assert!(validate(
        &db,
        "a",
        &format!("<img src=\"soreno-asset:{}\">", "0".repeat(64))
    )
    .is_err());
    let upper = reference
        .to_uppercase()
        .replace("SORENO-ASSET", "soreno-asset");
    assert!(validate(&db, "a", &format!("<img src=\"{upper}\">")).is_err());
    let short = &reference[..reference.len() - 1];
    assert!(validate(&db, "a", &format!("<img src='{short}'>")).is_err());
    // A text attribute only mentions a hash, which must still be the board's.
    let alts =
        format!("<img src=\"{reference}\" alt=\"{reference} (logo)\" title=\"Voir {reference}.\">");
    validate(&db, "a", &alts).unwrap();
    assert!(validate(&db, "b", &format!("<img alt=\"{reference} (logo)\">")).is_err());
    assert!(validate(&db, "b", &format!("<p>Voir {reference}.</p>")).is_err());
    assert!(validate(&db, "a", "<i style=\"background:url(soreno-asset:é)\">").is_err());
    // A prototype written as HTML in a script loads each of its images, all the board's.
    let gif = add(&db, "a", "gif", b"GIF89a").unwrap();
    let prototype = format!(
        "<script>el.innerHTML = '<img src=\"{reference}\"><p>a; b</p><img src=\"{gif}\">'</script>"
    );
    validate(&db, "a", &prototype).unwrap();
    assert!(validate(&db, "b", &prototype).is_err());
}

#[test]
fn references_own_every_hash_but_reject_loaded_urls_the_renderer_would_miss() {
    let hash = format!("{:x}", Sha256::digest(PNG));
    // A placeholder in text, as an old frame may show, is not a reference.
    for html in [
        "<code>soreno-asset:&lt;SHA-256&gt;</code> or soreno-asset:é",
        "<p>Référence (soreno-asset:&lt;SHA-256&gt;)</p>",
        "<p>« soreno-asset:x » or \"soreno-asset:x\"</p>",
        "<code>&lt;img src=&quot;soreno-asset:&lt;SHA-256&gt;&quot;&gt;</code>",
        "<code>&lt;img src=\"soreno-asset:x\"&gt;</code>",
        // Code shown in text or a text attribute is not loaded.
        "<code>background:url(soreno-asset:&lt;SHA-256&gt;)</code>",
        "<code>img.src = 'soreno-asset:x'</code>",
        "<script>const example = 'soreno-asset:x'</script>",
        "<img données='soreno-asset:example'>",
        "<script-example>img.src = 'soreno-asset:x'</script-example>",
        "<img alt=\"soreno-asset:x\" title='Voir soreno-asset:x.'>",
        "<script>// soreno-asset:x\nif (a<b) go()</script><p>(soreno-asset:x)</p>",
        "<style>/* soreno-asset:x */</style><code>url(soreno-asset:x)</code>",
        // A `.src` assignment inside a string is shown code; markup not given as HTML is text.
        "<script>code.textContent = \"img.src = 'soreno-asset:x'\"</script>",
        "<script>// it's here\nimg.alt = 'soreno-asset:x'; label.textContent = '<img src=\"soreno-asset:x\">'</script>",
        "<script>code.textContent = \"Icône : const img = new Image(); img.src = 'soreno-asset:x'\"</script>",
        "<script>code.textContent = \"img.src = \\\"soreno-asset:x\\\"\"; hint.textContent = 'it\\'s img.src = \\'soreno-asset:x\\''</script>",
    ] {
        assert!(references(html).unwrap().is_empty(), "{html}");
    }
    for html in [
        format!("<img src=\"soreno-asset:{hash}#icon\">"),
        format!("<i style=\"background:url(&quot;soreno-asset:{hash}&quot;)\">"),
        format!("<i style=\"background:url( soreno-asset:{hash} )\">"),
        format!("<style>i{{background:URL( 'soreno-asset:{hash}' )}}</style>"),
        format!("<img src = \"soreno-asset:{hash}\"><img src=soreno-asset:{hash}>"),
        format!("<img srcset=\"soreno-asset:{hash} 2x\">"),
        format!("<img srcset=\"soreno-asset:{hash}, soreno-asset:{hash} 2x\">"),
        format!("<img srcset=\"soreno-asset:{hash} 1x,soreno-asset:{hash},\">"),
        format!("<p>soreno-asset:{hash}</p><p>(soreno-asset:{hash}), soreno-asset:{hash},</p>"),
        // A hash shown in text is still rewritten, so still owned; a closed `srcset` list is not
        // continued by a later comma.
        format!("<code>&lt;img src=\"soreno-asset:{hash}\"&gt;</code>"),
        format!("<img srcset=\"soreno-asset:{hash} 1x\" alt=\"a, soreno-asset:x\">"),
        format!("<img src=\" soreno-asset:{hash} \"><i style=\"background:url('soreno-asset:{hash} ')\">"),
        format!("<img alt=\"soreno-asset:{hash} (logo)\" title=\"Voir soreno-asset:{hash}.\">"),
        format!("<p>soreno-asset:{hash}.png</p><code>img.src = 'soreno-asset:{hash}?v=1'</code>"),
        format!("<script>img.src = `soreno-asset:{hash}`; el.style.background = \"url(soreno-asset:{hash})\"</script>"),
        format!("<a href=\"soreno-asset:{hash}\"><img data-src='soreno-asset:{hash}'></a>"),
        format!("<script>el.innerHTML = '<img src=\"soreno-asset:{hash}\"><p>a; b</p><img src=\"soreno-asset:{hash}#x\">'</script>"),
    ] {
        assert_eq!(
            references(&html).unwrap(),
            BTreeSet::from([hash.as_str()]),
            "{html}"
        );
    }
    for suffix in [".png", "?v=1", "/x", "%20", "-2", "&x"] {
        let html = format!("<img src=\"soreno-asset:{hash}{suffix}\">");
        assert!(references(&html).is_err(), "{html}");
    }
    for html in [
        "<img src=soreno-asset:&lt;SHA-256&gt;>".to_string(),
        "<i style=\"background:url( soreno-asset:abc )\">".into(),
        "<style>i{background:URL( &quot;soreno-asset:abc&quot; )}</style>".into(),
        "<img src = ' soreno-asset:&lt;SHA-256&gt;'>".into(),
        format!("<img src=\"soreno-asset:{hash})\">"),
        format!("<img src=\"soreno-asset:{hash},x\">"),
        format!("<img src=soreno-asset:{hash}/>"),
        format!("<i style=\"background:url('soreno-asset:{hash})')\">"),
        format!("<i style=\"background:url(soreno-asset:{hash}')\">"),
        format!("<img srcset=\"soreno-asset:{hash} 1x, soreno-asset:abc 2x\">"),
        format!("<img src=\"soreno-asset:{hash},\">"),
        format!("<img src=\"soreno-asset:{hash} x\">"),
        format!("<i style=\"background:url('soreno-asset:{hash} suffixe')\">"),
        format!("<i style=\"background:url( soreno-asset:{hash} x)\">"),
        "<script>img.src = 'soreno-asset:abc'</script>".into(),
        format!("<script>if (a<b) img.src = `soreno-asset:{hash}.png`</script>"),
        "<style>i{background:url(soreno-asset:abc)}</style>".into(),
        format!("<a href=soreno-asset:{hash}.png><img poster='soreno-asset:x'>"),
        "<script>document.body.innerHTML = '<img src=\"soreno-asset:abc\">'</script>".into(),
        "<script>el.insertAdjacentHTML('beforeend', `<img alt=\"${a}\" src='soreno-asset:abc'>`)</script>".into(),
        "<script>// it's the hero\nimages['hero'].src = 'soreno-asset:abc'</script>".into(),
        // Every image of one HTML string is loaded, past a valid one or a `;` in its text.
        format!("<script>el.innerHTML = '<img src=\"soreno-asset:{hash}\"><img src=\"soreno-asset:abc\">'</script>"),
        "<script>el.innerHTML = '<p>a; b</p><img src=\"soreno-asset:abc\">'</script>".into(),
    ] {
        assert!(references(&html).is_err(), "{html}");
    }
}

#[test]
fn a_long_run_of_mentions_in_one_attribute_stays_linear() {
    let html = format!("<i title=\"{}\">", "=soreno-asset:x".repeat(32_000));
    assert!(references(&html).unwrap().is_empty());
}

#[test]
fn a_board_holds_limited_distinct_asset_bytes_without_breaking_its_frames() {
    let db = database();
    let gif = prepare(Some("gif"), b"GIF89a").unwrap();
    let image = prepare(Some("png"), PNG).unwrap();
    let limit = (PNG.len() + gif.bytes.len()) as i64;
    let png = import_within(&db, "a", &image, limit).unwrap();
    import_within(&db, "a", &gif, limit).unwrap();
    // The same content, imported again, is not counted twice.
    import_within(&db, "a", &image, limit).unwrap();
    let svg = prepare(Some("svg"), b"<svg/>").unwrap();
    assert!(import_within(&db, "a", &svg, limit).is_err());
    assert!(import_within(&db, "a", &svg, limit + 1).is_err());
    import_within(&db, "b", &svg, limit).unwrap();

    // A copy counts only what the destination lacks, and is refused whole past the limit.
    let both = format!("<img src=\"{png}\"><img src=\"soreno-asset:{}\">", gif.hash);
    assert!(copy_within(&db, "a", "b", &both, limit).is_err());
    assert!(validate(&db, "b", &png).unwrap_err().starts_with("Unknown"));
    copy_within(&db, "a", "b", &format!("<img src=\"{png}\">"), limit).unwrap();
    copy_within(&db, "a", "b", &format!("<img src=\"{png}\">"), 0).unwrap();
    // A board already past a lowered limit keeps using its assets.
    validate(&db, "a", &both).unwrap();
    assert!(import_within(&db, "a", &image, 1).is_ok());
}

#[test]
fn copied_assets_outlive_the_source_board_and_last_board_releases_the_blob() {
    let db = database();
    let reference = add(&db, "a", "png", PNG).unwrap();
    add(&db, "a", "gif", b"GIF89a").unwrap();
    let hash = reference.strip_prefix("soreno-asset:").unwrap();
    copy(&db, "a", "b", &format!("<img src=\"{reference}\">")).unwrap();
    // Only referenced assets are granted to the destination.
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM design_board_assets WHERE board_id = 'b'",
            [],
            |row| { row.get::<_, i64>(0) }
        )
        .unwrap(),
        1
    );
    assert!(copy(&db, "b", "a", &format!("soreno-asset:{}", "1".repeat(64))).is_err());

    db.execute("DELETE FROM design_boards WHERE id = 'a'", [])
        .unwrap();
    assert_eq!(load(&db, "b", hash).unwrap().1, PNG);
    assert_eq!(blob_count(&db), 1);
    db.execute("DELETE FROM design_boards WHERE id = 'b'", [])
        .unwrap();
    assert_eq!(blob_count(&db), 0);
}

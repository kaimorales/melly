use melly_core::learning::{LearningScope, ReadingKind, ReadingLocation, ReadingSelection};
use melly_core::models::Source;

fn passage() -> ReadingSelection {
    ReadingSelection {
        location: ReadingLocation {
            kind: ReadingKind::Wiki,
            id: r#"["pack","Moon"]"#.into(),
            locator: "Rotation".into(),
        },
        title: "Moon".into(),
        quote: "One orbit per rotation.".into(),
    }
}

#[test]
fn old_citations_load_without_a_reader_location() {
    let value =
        serde_json::json!({"id":"old","kind":"chat","title":"Past work","snippet":"evidence"});
    let source: Source = serde_json::from_value(value).unwrap();
    assert!(source.reading.is_none());
    assert!(
        serde_json::to_value(source)
            .unwrap()
            .get("reading")
            .is_none()
    );
}

#[test]
fn independently_selected_passages_get_stable_distinct_citations() {
    let a = passage();
    let mut b = a.clone();
    b.quote.push_str(" More evidence.");
    let source = a.clone().into_source().unwrap();
    assert_eq!(source.id, a.clone().into_source().unwrap().id);
    assert_ne!(source.id, b.into_source().unwrap().id);
    assert_eq!(source.snippet, a.quote);
    assert_eq!(source.reading.as_ref(), Some(&a.location));
    assert!(source.url.is_none());
}

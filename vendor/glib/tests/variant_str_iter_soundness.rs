//! Optimized regression for the mutable C out-argument in RUSTSEC-2024-0429.
use glib::{variant::ToVariant, Variant};

fn strings() -> Variant {
    std::hint::black_box(["first", "第二", "🦀", "last"].to_variant())
}

#[test]
fn next_preserves_values_and_borrows_the_live_variant() {
    let value = strings();
    let first = {
        let mut iter = value.array_iter_str().unwrap();
        let first = iter.next().unwrap();
        assert_eq!(iter.next(), Some("第二"));
        assert_eq!(iter.next(), Some("🦀"));
        assert_eq!(iter.next(), Some("last"));
        assert_eq!(iter.next(), None);
        first
    };
    assert_eq!(first, "first");
}

#[test]
fn nth_reads_the_requested_child() {
    let value = strings();
    let mut iter = value.array_iter_str().unwrap();
    assert_eq!(iter.nth(1), Some("第二"));
    assert_eq!(iter.nth(1), Some("last"));
    assert_eq!(iter.nth(0), None);
}

#[test]
fn last_reads_the_final_remaining_child() {
    let value = strings();
    assert_eq!(value.array_iter_str().unwrap().last(), Some("last"));
    let mut iter = value.array_iter_str().unwrap();
    assert_eq!(iter.next_back(), Some("last"));
    assert_eq!(iter.last(), Some("🦀"));
}

#[test]
fn next_back_preserves_reverse_order() {
    let value = strings();
    let mut iter = value.array_iter_str().unwrap();
    for expected in ["last", "🦀", "第二", "first"] {
        assert_eq!(iter.next_back(), Some(expected));
    }
    assert_eq!(iter.next_back(), None);
}

#[test]
fn nth_back_reads_the_requested_child() {
    let value = strings();
    let mut iter = value.array_iter_str().unwrap();
    assert_eq!(iter.nth_back(1), Some("🦀"));
    assert_eq!(iter.nth_back(1), Some("first"));
    assert_eq!(iter.nth_back(0), None);
}

#[test]
fn mixed_double_ended_consumption_preserves_bounds() {
    let value = strings();
    let mut iter = value.array_iter_str().unwrap();
    assert_eq!(iter.len(), 4);
    assert_eq!(iter.next(), Some("first"));
    assert_eq!(iter.next_back(), Some("last"));
    assert_eq!(iter.nth(0), Some("第二"));
    assert_eq!(iter.nth_back(0), Some("🦀"));
    assert_eq!(iter.len(), 0);
    assert_eq!(iter.next(), None);
    assert_eq!(iter.next_back(), None);
}

#[test]
fn empty_and_overflowed_iters_do_not_access_a_child() {
    let empty: Vec<&str> = Vec::new();
    let value = empty.to_variant();
    assert_eq!(value.array_iter_str().unwrap().next(), None);
    assert_eq!(value.array_iter_str().unwrap().last(), None);
    assert_eq!(value.array_iter_str().unwrap().next_back(), None);
    let value = strings();
    let mut forward = value.array_iter_str().unwrap();
    assert_eq!(forward.nth(usize::MAX), None);
    assert_eq!(forward.next(), None);
    let mut backward = value.array_iter_str().unwrap();
    assert_eq!(backward.nth_back(usize::MAX), None);
    assert_eq!(backward.next_back(), None);
}

#[test]
fn optimized_repeated_access_observes_every_c_pointer_write() {
    for _ in 0..1024 {
        let value = strings();
        assert_eq!(
            value.array_iter_str().unwrap().collect::<Vec<_>>(),
            ["first", "第二", "🦀", "last"]
        );
        assert_eq!(
            value.array_iter_str().unwrap().rev().collect::<Vec<_>>(),
            ["last", "🦀", "第二", "first"]
        );
    }
}

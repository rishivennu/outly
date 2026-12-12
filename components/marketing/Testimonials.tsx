"use client";

import { useState } from "react";
import { Pause, Play } from "lucide-react";
import type { PublicAppReview } from "@/lib/marketing/app-review-core";
import styles from "./landing-proof.module.css";

function Quote({ review }: { review: PublicAppReview }) {
  return <figure className={styles.quote}><blockquote>{review.quote}</blockquote><figcaption>{review.byline}</figcaption></figure>;
}

export function Testimonials({ reviews }: { reviews: PublicAppReview[] }) {
  const [paused, setPaused] = useState(false);
  if (!reviews.length) return null;
  // One or two short rows fit without motion. Only start a marquee when each row has at least three unique reviews.
  const marquee = reviews.length >= 6;
  const rows = marquee ? [reviews.filter((_, i) => i % 2 === 0), reviews.filter((_, i) => i % 2 === 1)] : [reviews];
  return (
    <section id="testimonials" className={styles.reviews} aria-labelledby="reviews-title" data-marquee={marquee} data-paused={paused}>
      <div className={styles.reviewHead}>
        <h2 id="reviews-title" className="display">What creators say</h2>
        {marquee && (
          <button type="button" className={styles.pause} onClick={() => setPaused(!paused)}>
            {paused ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
            {paused ? "Play reviews" : "Pause reviews"}
          </button>
        )}
      </div>
      {rows.map((row, i) => (
        <div key={i} className={styles.reviewWindow}>
          <div className={styles.reviewTrack}>
            <ul className={styles.reviewList}>{row.map((r, j) => <li key={j}><Quote review={r} /></li>)}</ul>
            {marquee && <ul aria-hidden="true" className={`${styles.reviewList} ${styles.clone}`}>{row.map((r, j) => <li key={j}><Quote review={r} /></li>)}</ul>}
          </div>
        </div>
      ))}
    </section>
  );
}

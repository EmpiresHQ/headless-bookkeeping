# Supplier memory: LLM always classifies; memory is context; identity anchored on a strong key

Classification (Category, VAT code, deductibility) is decided **per line item by the LLM, every time** — a single supplier can span many categories (you buy software *and* a pastry at Walmart), so a per-supplier "default category" short-circuit is wrong and error-prone. We don't optimize the LLM call away; calls are cheap, accuracy is not.

Memory splits in two, by authority:

- **Classification memory** (what this supplier's purchases tend to be, prior user corrections) is fed to the LLM as **context / a prior**, never a deterministic gate. Corrections accumulate as facts rather than overwriting a single default; the model weighs them. Retrieval (what to put in context) is deterministic; the decision is the model's. Accuracy guards stay at Policy (low-confidence / unknown supplier → approval), not at a skip.
- **Transactional memory** (identity keys, aliases, dedup keys, AR/AP/prepayment balances) stays **structured and authoritative**, feeding deterministic guards. It is never demoted to advisory "LLM context".

Supplier **identity is anchored on a strong registration key**, not a name: DK uses CVR (generally the VAT number). One legal entity can have many legitimate registered names (DK *binavne*) plus OCR variants, so name matching alone is unreliable — all names are aliases hanging off the key. What counts as the identity key, and an optional registry lookup (CVR → canonical name + binavne + address) to enrich aliases, are country-plugin responsibilities. Name-based fuzzy matching is only a fallback when no strong key is present (e.g. a foreign supplier without a VAT number), and then Policy gates anything uncertain.

## Amendment (2026-12-04): seller facts are independent of the supplier directory

Recorded with [ADR-0046](0046-single-vision-document-analysis-session.md). Target design; not implemented.

**Per-line classification is reaffirmed.** The current code classifies a whole document with one Category. That is an implementation gap, not a revision of the first paragraph above.

Being in the supplier directory and having enough seller facts to book a purchase are separate things:

- **Seller facts are kept for every document and business transaction**, whether or not a Supplier Entity exists. A one-off purchase is booked from its own confirmed seller facts with no Supplier attached.
- **An existing Supplier is reused only after verified identity matching** on the strong key. A model-proposed match is checked against the lookup results of the same analysis attempt and the identity evidence on the document.
- **A Supplier Entity is created only by the operator's explicit "Save supplier" action**, including for repeat purchases. The model may suggest saving; repetition is not authorization. Confirming a one-off expense never creates an Entity as a side effect.
- **Creation rechecks strong-key matches**, so saving cannot produce a duplicate of an existing Supplier.
- **Enough confirmed seller facts are retained without a Supplier** for posting, VAT resolution and duplicate checks. An unknown seller country is not defaulted to the Organization's country merely because no Entity exists; it stays unknown and is resolved by review.
- **A marketplace's actual seller is not identified from the platform's brand or name alone.**

Classification memory still hangs off a Supplier; a one-off seller has none.

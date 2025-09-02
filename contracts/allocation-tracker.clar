;; allocation-tracker.clar

;; Constants
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-INVALID-ENTITY u101)
(define-constant ERR-INVALID-RESOURCE-TYPE u102)
(define-constant ERR-INVALID-AMOUNT u103)
(define-constant ERR-ALREADY-EXISTS u104)
(define-constant ERR-NOT-FOUND u105)
(define-constant ERR-PAUSED u106)
(define-constant ERR-INVALID-TIMESTAMP u107)
(define-constant ERR-METADATA-TOO-LONG u108)
(define-constant ERR-INVALID-CATEGORY u109)
(define-constant ERR-MAX-HISTORY-EXCEEDED u110)
(define-constant ERR-INVALID-UPDATE-REASON u111)
(define-constant MAX-METADATA-LEN u1000)
(define-constant MAX-HISTORY-ENTRIES u50)
(define-constant MAX-CATEGORIES u10)

;; Data Variables
(define-data-var contract-paused bool false)
(define-data-var admin principal tx-sender)
(define-data-var total-allocations uint u0)

;; Data Maps
(define-map allocations
  { allocation-id: uint }
  {
    entity-id: uint,
    resource-type: (string-utf8 50),
    amount: uint,
    timestamp: uint,
    metadata: (string-utf8 1000),
    verified: bool,
    category: (string-utf8 50),
    submitter: principal
  }
)

(define-map entity-allocations
  { entity-id: uint }
  { allocation-ids: (list 100 uint) }
)

(define-map allocation-history
  { allocation-id: uint, version: uint }
  {
    amount: uint,
    timestamp: uint,
    update-reason: (string-utf8 200),
    updater: principal
  }
)

(define-map resource-categories
  { category: (string-utf8 50) }
  { description: (string-utf8 200), active: bool }
)

(define-map allocation-verifiers
  { allocation-id: uint }
  { verifiers: (list 10 principal), required-approvals: uint, current-approvals: uint }
)

;; Private Functions
(define-private (is-admin (caller principal))
  (is-eq caller (var-get admin))
)

(define-private (increment-total-allocations)
  (var-set total-allocations (+ (var-get total-allocations) u1))
  (ok (var-get total-allocations))
)

(define-private (append-allocation-to-entity (entity-id uint) (allocation-id uint))
  (let ((current-ids (default-to (list ) (get allocation-ids (map-get? entity-allocations {entity-id: entity-id})))))
    (map-set entity-allocations {entity-id: entity-id} {allocation-ids: (unwrap-panic (as-max-len? (append current-ids allocation-id) u100))})
  )
)

(define-private (add-history-entry (allocation-id uint) (amount uint) (reason (string-utf8 200)) (updater principal))
  (let ((allocation (unwrap! (map-get? allocations {allocation-id: allocation-id}) (err ERR-NOT-FOUND)))
        (current-history-count (len (unwrap! (map-get? allocation-history {allocation-id: allocation-id, version: u0}) (list)))))
    (if (>= current-history-count MAX-HISTORY-ENTRIES)
        (err ERR-MAX-HISTORY-EXCEEDED)
        (begin
          (map-set allocation-history
            {allocation-id: allocation-id, version: (+ current-history-count u1)}
            {amount: amount, timestamp: block-height, update-reason: reason, updater: updater})
          (ok true)
        )
    ))
)

;; Public Functions
(define-public (pause-contract)
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set contract-paused true)
    (ok true)
  )
)

(define-public (unpause-contract)
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set contract-paused false)
    (ok true)
  )
)

(define-public (set-admin (new-admin principal))
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set admin new-admin)
    (ok true)
  )
)

(define-public (submit-allocation (entity-id uint) (resource-type (string-utf8 50)) (amount uint) (metadata (string-utf8 1000)) (category (string-utf8 50)))
  (begin
    (asserts! (not (var-get contract-paused)) (err ERR-PAUSED))
    (asserts! (> amount u0) (err ERR-INVALID-AMOUNT))
    (asserts! (is-some (map-get? resource-categories {category: category})) (err ERR-INVALID-CATEGORY))
    (asserts! (<= (len metadata) MAX-METADATA-LEN) (err ERR-METADATA-TOO-LONG))
    ;; Assume RegistryContract validation would go here; for now, proceed
    (let ((allocation-id (unwrap! (increment-total-allocations) (err u999))))
      (map-set allocations
        {allocation-id: allocation-id}
        {
          entity-id: entity-id,
          resource-type: resource-type,
          amount: amount,
          timestamp: block-height,
          metadata: metadata,
          verified: false,
          category: category,
          submitter: tx-sender
        }
      )
      (append-allocation-to-entity entity-id allocation-id)
      (add-history-entry allocation-id amount u"Initial submission" tx-sender)
      (print { event: "allocation-submitted", id: allocation-id, entity: entity-id, amount: amount })
      (ok allocation-id)
    )
  )
)

(define-public (update-allocation (allocation-id uint) (new-amount uint) (reason (string-utf8 200)))
  (let ((allocation (unwrap! (map-get? allocations {allocation-id: allocation-id}) (err ERR-NOT-FOUND))))
    (asserts! (not (var-get contract-paused)) (err ERR-PAUSED))
    (asserts! (or (is-admin tx-sender) (is-eq (get submitter allocation) tx-sender)) (err ERR-UNAUTHORIZED))
    (asserts! (> new-amount u0) (err ERR-INVALID-AMOUNT))
    (asserts! (> (len reason) u0) (err ERR-INVALID-UPDATE-REASON))
    (map-set allocations
      {allocation-id: allocation-id}
      (merge allocation {amount: new-amount, timestamp: block-height})
    )
    (add-history-entry allocation-id new-amount reason tx-sender)
    (print { event: "allocation-updated", id: allocation-id, new-amount: new-amount, reason: reason })
    (ok true)
  )
)

(define-public (verify-allocation (allocation-id uint))
  (let ((allocation (unwrap! (map-get? allocations {allocation-id: allocation-id}) (err ERR-NOT-FOUND)))
        (verifiers (default-to {verifiers: (list ), required-approvals: u1, current-approvals: u0} (map-get? allocation-verifiers {allocation-id: allocation-id}))))
    (asserts! (not (var-get contract-paused)) (err ERR-PAUSED))
    ;; Assume verifier role check; for sophistication, require multi-approval
    (let ((new-approvals (+ (get current-approvals verifiers) u1)))
      (map-set allocation-verifiers {allocation-id: allocation-id} (merge verifiers {current-approvals: new-approvals}))
      (if (>= new-approvals (get required-approvals verifiers))
          (begin
            (map-set allocations {allocation-id: allocation-id} (merge allocation {verified: true}))
            (print { event: "allocation-verified", id: allocation-id })
            (ok true)
          )
          (ok false) ;; Pending more approvals
      )
    )
  )
)

(define-public (add-resource-category (category (string-utf8 50)) (description (string-utf8 200)))
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (asserts! (is-none (map-get? resource-categories {category: category})) (err ERR-ALREADY-EXISTS))
    (map-set resource-categories {category: category} {description: description, active: true})
    (ok true)
  )
)

(define-public (set-verification-requirements (allocation-id uint) (required-approvals uint) (verifier-list (list 10 principal)))
  (let ((allocation (unwrap! (map-get? allocations {allocation-id: allocation-id}) (err ERR-NOT-FOUND))))
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (asserts! (> required-approvals u0) (err ERR-INVALID-AMOUNT))
    (map-set allocation-verifiers {allocation-id: allocation-id} {verifiers: verifier-list, required-approvals: required-approvals, current-approvals: u0})
    (ok true)
  )
)

;; Read-Only Functions
(define-read-only (get-allocation (allocation-id uint))
  (map-get? allocations {allocation-id: allocation-id})
)

(define-read-only (get-entity-allocations (entity-id uint))
  (map-get? entity-allocations {entity-id: entity-id})
)

(define-read-only (get-allocation-history (allocation-id uint) (version uint))
  (map-get? allocation-history {allocation-id: allocation-id, version: version})
)

(define-read-only (get-total-allocations)
  (var-get total-allocations)
)

(define-read-only (get-resource-category (category (string-utf8 50)))
  (map-get? resource-categories {category: category})
)

(define-read-only (is-contract-paused)
  (var-get contract-paused)
)

(define-read-only (get-admin)
  (var-get admin)
)

(define-read-only (get-verification-status (allocation-id uint))
  (map-get? allocation-verifiers {allocation-id: allocation-id})
)
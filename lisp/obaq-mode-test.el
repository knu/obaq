;;; obaq-mode-test.el --- Tests for obaq-mode -*- lexical-binding: t; -*-

;; Copyright (c) 2026 Akinori Musha
;;
;; All rights reserved.

;;; Commentary:

;; Unit tests for obaq-mode.

;;; Code:

(require 'ert)

;; Mock dependencies
(defvar obsidian-directory "/tmp/obaq-test-vault")

(unless (fboundp 'gfm-mode)
  (define-derived-mode gfm-mode text-mode "GFM"))

(unless (fboundp 'obsidian-follow-link-at-point)
  (defun obsidian-follow-link-at-point ()))

(require 'obaq-mode)

;; Define mock gfm-view-mode after require to override the autoload
(when (autoloadp (symbol-function 'gfm-view-mode))
  (define-derived-mode gfm-view-mode gfm-mode "GFM-View"
    (setq buffer-read-only t)))

(defmacro obaq-test-with-temp-buffer (content &rest body)
  "Create a temp buffer with CONTENT in gfm-mode and run BODY."
  (declare (indent 1))
  `(let ((temp-file (make-temp-file "obaq-test" nil ".md")))
     (unwind-protect
         (progn
           (with-temp-file temp-file
             (insert ,content))
           (find-file temp-file)
           (gfm-mode)
           (obaq-buffer-mode 1)
           ,@body)
       (when (get-file-buffer temp-file)
         (kill-buffer (get-file-buffer temp-file)))
       (delete-file temp-file))))

;;; Basic functionality tests

(ert-deftest obaq-test-saving-buffer-guard ()
  "Test that obaq-mode--saving-buffer prevents recursion."
  (obaq-test-with-temp-buffer "# Test\n"
    (should-not obaq-mode--saving-buffer)
    (setq obaq-mode--saving-buffer t)
    (should obaq-mode--saving-buffer)
    (should-not (and (not obaq-mode--saving-buffer) t))
    (setq obaq-mode--saving-buffer nil)))

(ert-deftest obaq-test-view-mode-detection ()
  "Test that view mode is correctly detected."
  (obaq-test-with-temp-buffer "# Test\n"
    (should (derived-mode-p 'gfm-mode))
    (should-not (derived-mode-p 'gfm-view-mode))
    (gfm-view-mode)
    (should (derived-mode-p 'gfm-view-mode))
    (let ((was-view (derived-mode-p 'gfm-view-mode 'markdown-view-mode)))
      (should was-view))))

(ert-deftest obaq-test-refresh-display-preserves-mode ()
  "Test that refresh-display preserves the major mode."
  (obaq-test-with-temp-buffer "# Test\n"
    (gfm-view-mode)
    (should (derived-mode-p 'gfm-view-mode))
    (let ((mode-before major-mode))
      (obaq-mode--refresh-display (point-min) (point-max))
      (should (derived-mode-p 'gfm-view-mode)))))

;;; Render and restore tests

(ert-deftest obaq-test-render-and-restore ()
  "Test rendering and restoring blocks."
  (obaq-test-with-temp-buffer "# Test\n\n```base\ntest\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (should (obaq-mode--query-blocks))
      (should-not (obaq-mode--rendered-regions))
      (obaq-mode--render-all)
      (should (obaq-mode--rendered-regions))
      (should-not (obaq-mode--query-blocks))
      (obaq-mode-restore-all)
      (should-not (obaq-mode--rendered-regions))
      (should (obaq-mode--query-blocks)))))

(ert-deftest obaq-test-view-mode-render ()
  "Test rendering in view mode."
  (obaq-test-with-temp-buffer "# Test\n\n```base\ntest\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (gfm-view-mode)
      (obaq-view-mode 1)
      (should (obaq-mode--rendered-regions))
      (should obaq-view-mode))))

(ert-deftest obaq-test-view-mode-detection-before-restore ()
  "Test view mode is detected before any buffer modifications."
  (obaq-test-with-temp-buffer "# Test\n\n```base\ntest\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (gfm-view-mode)
      (obaq-view-mode 1)
      (let* ((before-anything (derived-mode-p 'gfm-view-mode 'markdown-view-mode))
             (major-mode-before major-mode))
        (should before-anything)
        (should (eq major-mode-before 'gfm-view-mode))
        (when (obaq-mode--rendered-regions)
          (let ((before-restore (derived-mode-p 'gfm-view-mode 'markdown-view-mode)))
            (obaq-mode-restore-all)
            (let ((after-restore (derived-mode-p 'gfm-view-mode 'markdown-view-mode)))
              (should (eq before-restore after-restore)))))))))

;;; Write-contents tests

(ert-deftest obaq-test-write-contents-full-cycle ()
  "Test complete write-contents cycle including re-render."
  (obaq-test-with-temp-buffer "# Test\n\n```base\ntest\n```\n"
    (let ((render-count 0)
          (save-count 0)
          (revert-count 0))
      (cl-letf (((symbol-function 'obaq-mode--render-block)
                 (lambda (block)
                   (cl-incf render-count)
                   "Rendered\n"))
                ((symbol-function 'save-buffer)
                 (lambda (&rest _)
                   (cl-incf save-count)))
                ((symbol-function 'revert-buffer)
                 (lambda (&rest _)
                   (cl-incf revert-count))))
        (gfm-view-mode)
        (obaq-view-mode 1)
        (should (obaq-mode--rendered-regions))
        (should (>= render-count 1))
        (let ((initial-render-count render-count))
          (obaq-mode--write-contents)
          (should (= save-count 1))
          (should (= revert-count 1))
          (should (> render-count initial-render-count)))))))

(ert-deftest obaq-test-write-contents-non-view-mode ()
  "Test write-contents in non-view mode (gfm-mode with rendered blocks)."
  (obaq-test-with-temp-buffer "# Test\n\n```base\ntest\n```\n"
    (let ((render-count 0))
      (cl-letf (((symbol-function 'obaq-mode--render-block)
                 (lambda (block)
                   (cl-incf render-count)
                   "Rendered\n"))
                ((symbol-function 'save-buffer) #'ignore)
                ((symbol-function 'revert-buffer) #'ignore))
        (obaq-mode--render-all)
        (should (derived-mode-p 'gfm-mode))
        (should-not (derived-mode-p 'gfm-view-mode))
        (should-not obaq-view-mode)
        (should (obaq-mode--rendered-regions))
        (let ((initial-render-count render-count))
          (obaq-mode--write-contents)
          (should (> render-count initial-render-count))
          (should (obaq-mode--rendered-regions)))))))

(ert-deftest obaq-test-write-contents-with-real-revert ()
  "Test write-contents with simulated real revert behavior."
  (obaq-test-with-temp-buffer "# Test\n\n```base\ntest\n```\n"
    (let ((render-count 0)
          (original-content (buffer-string)))
      (cl-letf (((symbol-function 'obaq-mode--render-block)
                 (lambda (block)
                   (cl-incf render-count)
                   "Rendered\n"))
                ((symbol-function 'save-buffer) #'ignore)
                ((symbol-function 'revert-buffer)
                 (lambda (&rest _)
                   (let ((inhibit-read-only t))
                     (erase-buffer)
                     (insert original-content)))))
        (obaq-mode--render-all)
        (should (obaq-mode--rendered-regions))
        (should (= 0 (length (obaq-mode--query-blocks))))
        (let ((initial-render-count render-count))
          (obaq-mode--write-contents)
          (should (> render-count initial-render-count))
          (should (obaq-mode--rendered-regions)))))))

(ert-deftest obaq-test-write-contents-formatter-blocks ()
  "Test write-contents with formatter blocks in non-view mode."
  (obaq-test-with-temp-buffer "# Test\n\n```js formatter=test\nconsole.log('hi')\n```\n"
    (let ((render-count 0)
          (format-count 0)
          (original-content (buffer-string))
          (obaq-enable-code-block-formatter-p t))
      (cl-letf (((symbol-function 'obaq-mode--render-block)
                 (lambda (block)
                   (cl-incf render-count)
                   "Rendered base\n"))
                ((symbol-function 'obaq-mode--format-block)
                 (lambda (block)
                   (cl-incf format-count)
                   "Formatted output\n"))
                ((symbol-function 'save-buffer) #'ignore)
                ((symbol-function 'revert-buffer)
                 (lambda (&rest _)
                   (let ((inhibit-read-only t))
                     (erase-buffer)
                     (insert original-content)))))
        (setq obaq-view-mode--rendering-as-view t)
        (unwind-protect
            (obaq-mode--render-all)
          (setq obaq-view-mode--rendering-as-view nil))
        (should (obaq-mode--rendered-regions))
        (should (= format-count 1))
        (let ((initial-format-count format-count))
          (obaq-mode--write-contents)
          (should (> format-count initial-format-count))
          (should (obaq-mode--rendered-regions)))))))

;;; Hook order tests

(ert-deftest obaq-test-write-contents-hook-state ()
  "Test that write-contents-functions is called with correct buffer state."
  (obaq-test-with-temp-buffer "# Test\n\n```base\ntest\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (gfm-view-mode)
      (obaq-view-mode 1)
      (let ((hook-states nil))
        (add-hook 'write-contents-functions
                  (lambda ()
                    (push (list :mode major-mode
                                :view-mode (derived-mode-p 'gfm-view-mode)
                                :regions (and (obaq-mode--rendered-regions) t))
                          hook-states)
                    nil)
                  nil t)
        (set-buffer-modified-p t)
        (cl-letf (((symbol-function 'write-region) #'ignore))
          (save-buffer))
        (when hook-states
          (let ((state (car (last hook-states))))
            (should (eq (plist-get state :mode) 'gfm-view-mode))
            (should (plist-get state :view-mode))))))))

;;; Block detection tests

(ert-deftest obaq-test-base-blocks-detection ()
  "Test detection of base blocks."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery1\n```\n\nText\n\n```base\nquery2\n```\n"
    (let ((blocks (obaq-mode--query-blocks)))
      (should (= 2 (length blocks)))
      (should (string= "query1\n" (plist-get (nth 0 blocks) :content)))
      (should (string= "query2\n" (plist-get (nth 1 blocks) :content))))))

(ert-deftest obaq-test-formatter-blocks-detection ()
  "Test detection of formatter blocks."
  (obaq-test-with-temp-buffer "# Test\n\n```js formatter=prettier\ncode\n```\n"
    (let ((obaq-enable-code-block-formatter-p t))
      (let ((blocks (obaq-mode--formatter-blocks)))
        (should (= 1 (length blocks)))
        (should (string= "prettier" (plist-get (car blocks) :formatter)))
        (should (string= "js" (plist-get (car blocks) :lang)))))))

(ert-deftest obaq-test-formatter-info-parsing ()
  "Test parsing of formatter info from fence lines."
  (should (obaq-mode--formatter-info "```js formatter=test"))
  (should (obaq-mode--formatter-info "```python formatter=black"))
  (should-not (obaq-mode--formatter-info "```base"))
  (should-not (obaq-mode--formatter-info "```js"))
  (should-not (obaq-mode--formatter-info "``` formatter=test"))
  (let ((info (obaq-mode--formatter-info "```typescript formatter=prettier")))
    (should (string= "typescript" (plist-get info :lang)))
    (should (string= "prettier" (plist-get info :formatter)))))

(ert-deftest obaq-test-block-at-point ()
  "Test finding block at point."
  ;; Buffer: "# Test\n\n```base\nquery\n```\n# End\n"
  ;;          12345678 9      17    22  26
  ;; Block spans from position 9 (start of ```base) to 26 (end of ```)
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n# End\n"
    (goto-char (point-min))
    (should-not (obaq-mode--block-at-point))
    ;; Just before block start
    (goto-char 8)
    (should-not (obaq-mode--block-at-point))
    ;; At block start
    (goto-char 9)
    (should (obaq-mode--block-at-point))
    ;; Inside content
    (search-forward "query")
    (should (obaq-mode--block-at-point))
    ;; At closing fence
    (search-forward "```")
    (backward-char 3)
    (should (obaq-mode--block-at-point))
    ;; Just after block end (at newline after ```)
    (goto-char 27)
    (should-not (obaq-mode--block-at-point))
    (goto-char (point-max))
    (should-not (obaq-mode--block-at-point))))

(ert-deftest obaq-test-rendered-region-at-point ()
  "Test finding rendered region at point."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered output\n")))
      (should-not (obaq-mode--rendered-region-at-point))
      (obaq-mode--render-all)
      (search-forward "Rendered")
      (should (obaq-mode--rendered-region-at-point))
      (goto-char (point-min))
      (should-not (obaq-mode--rendered-region-at-point)))))

(ert-deftest obaq-test-renderable-blocks-exist-p ()
  "Test checking for renderable blocks."
  (obaq-test-with-temp-buffer "# No blocks\n"
    (should-not (obaq-mode-renderable-blocks-exist-p)))
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n"
    (should (obaq-mode-renderable-blocks-exist-p)))
  (obaq-test-with-temp-buffer "# Test\n\n```js formatter=test\ncode\n```\n"
    (let ((obaq-enable-code-block-formatter-p nil))
      (should-not (obaq-mode-renderable-blocks-exist-p)))
    (let ((obaq-enable-code-block-formatter-p t))
      (should (obaq-mode-renderable-blocks-exist-p)))))

;;; Toggle and command tests

(ert-deftest obaq-test-toggle-block ()
  "Test toggling a single block."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (search-forward "query")
      (obaq-mode-toggle-block)
      (should (obaq-mode--rendered-regions))
      (search-forward "Rendered")
      (obaq-mode-toggle-block)
      (should-not (obaq-mode--rendered-regions))
      (should (obaq-mode--query-blocks)))))

(ert-deftest obaq-test-replace-all ()
  "Test replacing all blocks."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nq1\n```\n# End\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n"))
              ((symbol-function 'obaq-mode--fontify-region) #'ignore))
      (should (= 1 (length (obaq-mode--query-blocks))))
      (obaq-mode-replace-all)
      (should (= 1 (length (obaq-mode--rendered-regions))))
      (should-not (obaq-mode--query-blocks))
      ;; Block does not include trailing newline, original newline remains
      (should (string= "# Test\n\nRendered\n\n# End\n"
                       (buffer-substring-no-properties (point-min) (point-max))))
      (obaq-mode-restore-all)
      (should-not (obaq-mode--rendered-regions))
      (should (= 1 (length (obaq-mode--query-blocks)))))))

(ert-deftest obaq-test-insert-after-replaced-block ()
  "Test that text can be inserted after a replaced block."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n# End\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n"))
              ((symbol-function 'obaq-mode--fontify-region) #'ignore))
      (obaq-mode-replace-all)
      (let* ((regions (obaq-mode--rendered-regions))
             (region (car regions))
             (end (plist-get region :end)))
        ;; Insert at position after the hidden newline (start of # End line)
        (goto-char (1+ end))
        (insert "INSERTED\n")
        ;; Inserted text should be visible (not covered by overlay)
        (should (string= "# Test\n\nRendered\n\nINSERTED\n# End\n"
                         (buffer-substring-no-properties (point-min) (point-max))))
        ;; Save should preserve inserted text
        (obaq-mode-restore-all)
        (should (string-match-p "INSERTED" (buffer-string)))))))

(ert-deftest obaq-test-replace-all-formatter-blocks ()
  "Test replacing all formatter blocks in buffer mode."
  (obaq-test-with-temp-buffer "# Test\n\n```js formatter=test\ncode1\n```\n\n```py formatter=black\ncode2\n```\n"
    (let ((obaq-enable-code-block-formatter-p t))
      (cl-letf (((symbol-function 'obaq-mode--format-block)
                 (lambda (block) "Formatted\n"))
                ((symbol-function 'obaq-mode--fontify-region) #'ignore))
        (should-not obaq-view-mode)
        (should (= 2 (length (obaq-mode--formatter-blocks))))
        (obaq-mode-replace-all)
        (should (= 2 (length (obaq-mode--rendered-regions))))
        (should-not (obaq-mode--formatter-blocks))
        (obaq-mode-restore-all)
        (should-not (obaq-mode--rendered-regions))
        (should (= 2 (length (obaq-mode--formatter-blocks))))))))

(ert-deftest obaq-test-toggle-block-error-when-no-block ()
  "Test that toggle-block signals error when not on a block."
  (obaq-test-with-temp-buffer "# No blocks here\n"
    (should-error (obaq-mode-toggle-block) :type 'user-error)))

(ert-deftest obaq-test-restore-block ()
  "Test restoring a single rendered block."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (search-forward "query")
      (obaq-mode-toggle-block)
      (should (obaq-mode--rendered-regions))
      (search-forward "Rendered")
      (obaq-mode-restore-block)
      (should-not (obaq-mode--rendered-regions))
      (should (obaq-mode--query-blocks)))))

(ert-deftest obaq-test-restore-block-error-when-not-rendered ()
  "Test that restore-block signals error when not on a rendered block."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n"
    (search-forward "query")
    (should-error (obaq-mode-restore-block) :type 'user-error)))

;;; Revert tests

(ert-deftest obaq-test-revert-preserves-replaced-state ()
  "Test that revert-buffer preserves replaced block state."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n# End\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n"))
              ((symbol-function 'obaq-mode--fontify-region) #'ignore))
      (obaq-mode-replace-all)
      (should (obaq-mode--rendered-regions))
      (should-not (obaq-mode--query-blocks))
      ;; Revert should preserve replaced state
      (revert-buffer t t)
      (should (obaq-mode--rendered-regions))
      (should-not (obaq-mode--query-blocks))
      ;; Should still be able to restore
      (obaq-mode-restore-all)
      (should-not (obaq-mode--rendered-regions))
      (should (obaq-mode--query-blocks)))))

(ert-deftest obaq-test-revert-preserves-partial-replaced-state ()
  "Test that revert-buffer only re-renders previously replaced blocks."
  (obaq-test-with-temp-buffer "```base\nfirst\n```\n\n```base\nsecond\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n"))
              ((symbol-function 'obaq-mode--fontify-region) #'ignore))
      ;; Replace only the first block
      (goto-char (point-min))
      (search-forward "first")
      (obaq-mode-toggle-block)
      (should (= 1 (length (obaq-mode--rendered-regions))))
      (should (= 1 (length (obaq-mode--query-blocks))))
      ;; Revert should only re-render the first block
      (revert-buffer t t)
      (should (= 1 (length (obaq-mode--rendered-regions))))
      (should (= 1 (length (obaq-mode--query-blocks)))))))

;;; View mode tests

(ert-deftest obaq-test-view-quit ()
  "Test quitting view mode."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (obaq-view-enter)
      (should obaq-view-mode)
      (should (derived-mode-p 'gfm-view-mode))
      (should (obaq-mode--rendered-regions))
      (obaq-view-quit)
      (should-not obaq-view-mode)
      (should (derived-mode-p 'gfm-mode))
      (should-not (derived-mode-p 'gfm-view-mode))
      (should-not (obaq-mode--rendered-regions)))))

(ert-deftest obaq-test-view-enter-requires-gfm-mode ()
  "Test that view-enter requires gfm-mode."
  (obaq-test-with-temp-buffer "# Test\n"
    (text-mode)
    (should-error (obaq-view-enter) :type 'user-error)))

;;; Multiple blocks tests

(ert-deftest obaq-test-multiple-blocks-render-order ()
  "Test that multiple blocks are rendered in correct order."
  (obaq-test-with-temp-buffer "```base\nfirst\n```\n\ntext\n\n```base\nsecond\n```\n"
    (let ((render-order nil))
      (cl-letf (((symbol-function 'obaq-mode--render-block)
                 (lambda (block)
                   (push (plist-get block :content) render-order)
                   "R\n")))
        (obaq-mode--render-all)
        (should (= 2 (length render-order)))
        (should (obaq-mode--rendered-regions))))))

(ert-deftest obaq-test-mixed-base-and-formatter-blocks ()
  "Test handling of mixed base and formatter blocks."
  (obaq-test-with-temp-buffer "```base\nquery\n```\n\n```js formatter=test\ncode\n```\n"
    (let ((obaq-enable-code-block-formatter-p t)
          (base-count 0)
          (format-count 0))
      (cl-letf (((symbol-function 'obaq-mode--render-block)
                 (lambda (block)
                   (cl-incf base-count)
                   "Base rendered\n"))
                ((symbol-function 'obaq-mode--format-block)
                 (lambda (block)
                   (cl-incf format-count)
                   "Formatter rendered\n")))
        (setq obaq-view-mode--rendering-as-view t)
        (unwind-protect
            (obaq-mode--render-all)
          (setq obaq-view-mode--rendering-as-view nil))
        (should (= 1 base-count))
        (should (= 1 format-count))
        (should (= 2 (length (obaq-mode--rendered-regions))))))))

;;; Permanent local tests

(ert-deftest obaq-test-permanent-local-survives-mode-change ()
  "Test that permanent-local variables survive major mode changes."
  (obaq-test-with-temp-buffer "# Test\n\n```base\nquery\n```\n"
    (cl-letf (((symbol-function 'obaq-mode--render-block)
               (lambda (block) "Rendered\n")))
      (obaq-mode--render-all)
      (should (obaq-mode--rendered-regions))
      (setq obaq-mode--saving-buffer t)
      (gfm-view-mode)
      (should obaq-mode--saving-buffer)
      (setq obaq-mode--saving-buffer nil))))

(ert-deftest obaq-test-raw-block-type-detection ()
  "Test detection of block types from raw content."
  (should (obaq-mode--raw-query-block-p "```base\nquery\n```"))
  (should (obaq-mode--raw-query-block-p "```  base\nquery\n```"))
  (should (obaq-mode--raw-query-block-p "```dataviewjs\ncode\n```"))
  (should-not (obaq-mode--raw-formatter-block-p "```dataviewjs formatter=test\ncode\n```"))
  (should-not (obaq-mode--raw-query-block-p "```js\ncode\n```"))
  (should (obaq-mode--raw-formatter-block-p "```js formatter=test\ncode\n```"))
  (should-not (obaq-mode--raw-formatter-block-p "```base\nquery\n```"))
  (should-not (obaq-mode--raw-formatter-block-p "```js\ncode\n```")))

(ert-deftest obaq-test-dataviewjs-trust-is-global-and-path-bound ()
  (let ((obaq-dataviewjs-trusted-vaults nil))
    (obaq-test-with-temp-buffer "```dataviewjs\ndv.paragraph('Report');\n```\n"
      (let* ((obsidian-directory (file-name-directory buffer-file-name))
             (block (list :lang "dataviewjs" :content "dv.paragraph('Report');")))
        (setq-local obaq-dataviewjs-trusted-vaults (list obsidian-directory))
        (should-not (obaq-mode--trusted-dataviewjs-vault))
        (should-not (obaq-mode--query-blocks))
        (should-error (obaq-mode--render-block block) :type 'user-error)
        (kill-local-variable 'obaq-dataviewjs-trusted-vaults)
        (let ((obaq-dataviewjs-trusted-vaults (list obsidian-directory)))
          (should (obaq-mode--trusted-dataviewjs-vault))
          (let ((buffer-file-name (expand-file-name "../outside.md" obsidian-directory)))
            (should-not (obaq-mode--trusted-dataviewjs-vault))))))))

(ert-deftest obaq-test-dataviewjs-render-refresh-and-restore ()
  (let ((source "```dataviewjs\ndv.paragraph('Report');\n```\n"))
    (obaq-test-with-temp-buffer source
      (let ((obsidian-directory (file-name-directory buffer-file-name))
            (obaq-mode-command "/configured/bin/obaq")
            (buffer-path (file-truename buffer-file-name))
            (calls 0))
        (let ((obaq-dataviewjs-trusted-vaults (list obsidian-directory)))
          (cl-letf (((symbol-function 'syntax-propertize)
                     (lambda (_end)
                       ;; The mock GFM mode has no Markdown syntax engine.
                       (with-silent-modifications
                         (put-text-property 1 4 'markdown-gfm-block-begin t)
                         (put-text-property (- (point-max) 4) (1- (point-max))
                                            'markdown-gfm-block-end t))))
                    ((symbol-function 'process-file)
                     (lambda (command _infile _destination _display &rest args)
                       (cl-incf calls)
                       (let ((script (substring (cadr (member "-e" args)) 1)))
                         (should (string-suffix-p ".dvjs" script))
                         (should (equal (with-temp-buffer
                                          (insert-file-contents script)
                                          (buffer-string))
                                        "dv.paragraph('Report');\n")))
                       (should (equal (cadr (member "-l" args)) "dataviewjs"))
                       (should (equal (cadr (member "--this" args)) buffer-path))
                       (should (equal command "/configured/bin/obaq"))
                       (insert "Report\n")
                       0)))
            (obaq-mode-replace-all)
            (should (obaq-mode--rendered-regions))
            (obaq-mode-refresh-all)
            (should (= calls 2))
            (obaq-mode-restore-all)
            (should (equal (buffer-string) source))))))))

(ert-deftest obaq-test-dataviewjs-checks-effective-vault-and-symlinks ()
  (let ((sandbox (make-temp-file "obaq-vault-" t)))
    (unwind-protect
        (let* ((root (expand-file-name "vault" sandbox))
               (config (expand-file-name ".obsidian" root))
               (obsidian-directory (expand-file-name "notes" root))
               (outside (expand-file-name "outside.md" sandbox))
               (linked-note (expand-file-name "linked.md" obsidian-directory)))
          (make-directory config t)
          (make-directory obsidian-directory)
          (write-region "{}" nil (expand-file-name "app.json" config) nil 'silent)
          (write-region "# Outside" nil outside nil 'silent)
          (make-symbolic-link outside linked-note)
          (with-temp-buffer
            (let ((obaq-dataviewjs-trusted-vaults (list obsidian-directory))
                  (buffer-file-name (expand-file-name "inside.md" obsidian-directory)))
              (should-not (obaq-mode--trusted-dataviewjs-vault)))
            (let ((obaq-dataviewjs-trusted-vaults (list root))
                  (buffer-file-name linked-note))
              (should-not (obaq-mode--trusted-dataviewjs-vault)))))
      (delete-directory sandbox t))))

(ert-deftest obaq-test-command-ignores-buffer-local-override ()
  (let ((obaq-mode-command "/configured/bin/obaq"))
    (with-temp-buffer
      (setq-local obaq-mode-command "/note/bin/obaq")
      (should (equal (obaq-mode--resolve-command) "/configured/bin/obaq")))))

(ert-deftest obaq-test-dataviewjs-skips-raw-html ()
  (obaq-test-with-temp-buffer "<pre>\n```dataviewjs\nexample\n```\n</pre>\n"
    (let ((obsidian-directory (file-name-directory buffer-file-name)))
      (let ((obaq-dataviewjs-trusted-vaults (list obsidian-directory)))
        (goto-char (point-min))
        (forward-line 1)
        ;; Mimic Markdown mode marking a fence inside a raw HTML block.
        (put-text-property (point) (line-end-position) 'markdown-gfm-block-begin t)
        (forward-line 2)
        (put-text-property (point) (line-end-position) 'markdown-gfm-block-end t)
        (should-not (obaq-mode--query-blocks))))))

(ert-deftest obaq-test-update-index-refreshes-displayed-queries-after-success ()
  (obaq-test-with-temp-buffer ""
    (let* ((obsidian-directory (file-name-directory buffer-file-name))
           (obaq-mode-command "/configured/bin/obaq")
           (query '(:raw "```base\nquery\n```"))
           (formatter '(:raw "```sh formatter=report\ncode\n```"))
           (source (current-buffer))
           output sentinel refreshed)
      (should (eq (key-binding (kbd "C-c C-q i")) #'obaq-mode-update-index))
      (should (eq (lookup-key obaq-view-mode-map (kbd "I")) #'obaq-mode-update-index))
      (cl-letf (((symbol-function 'make-process)
                 (lambda (&rest args)
                   (should (equal (plist-get args :command)
                                  (list "/configured/bin/obaq" "index" "-d"
                                        obsidian-directory)))
                   (setq output (plist-get args :buffer)
                         sentinel (plist-get args :sentinel))
                   'process))
                ((symbol-function 'process-status) (lambda (_process) 'exit))
                ((symbol-function 'process-exit-status) (lambda (_process) 0))
                ((symbol-function 'process-buffer) (lambda (_process) output))
                ((symbol-function 'obaq-mode--rendered-regions)
                 (lambda () (list query formatter)))
                ((symbol-function 'obaq-mode--refresh-query-regions)
                 (lambda (regions)
                   (should (eq (current-buffer) source))
                   (setq refreshed regions))))
        (obaq-mode-update-index)
        (should-not refreshed)
        (with-current-buffer output (insert "Vault index: 1 updated\n"))
        (with-temp-buffer (funcall sentinel 'process "finished\n"))
        (should (equal refreshed (list query)))
        (should-not (buffer-live-p output))))))

(ert-deftest obaq-test-index-failure-keeps-displayed-results ()
  (let ((source (current-buffer))
        (output (generate-new-buffer " *obaq-index-test*")))
    (unwind-protect
        (cl-letf (((symbol-function 'process-status) (lambda (_process) 'exit))
                  ((symbol-function 'process-exit-status) (lambda (_process) 1))
                  ((symbol-function 'process-buffer) (lambda (_process) output))
                  ((symbol-function 'obaq-mode--rendered-regions)
                   (lambda () (ert-fail "A failed index must not refresh results"))))
          (with-current-buffer output (insert "Error: index unavailable\n"))
          (obaq-mode--index-finished source nil 'process "exited\n")
          (should-not (buffer-live-p output)))
      (when (buffer-live-p output) (kill-buffer output)))))

(provide 'obaq-mode-test)
;;; obaq-mode-test.el ends here

# PDF-вход для единого анализа документов

Проверено по первичным источникам 2026-12-04. Это исследование, а не принятое архитектурное решение; реализация и production-конфигурация не изменялись.

## Вывод

Приём PDF — возможность всего API/сервиса, а не обязательное свойство нейронной модели. Для текущего Qwen/ik_llama разумное решение — подготовка страниц перед vision-входом. Отдельная обученная «PDF-голова» для уже работающего пути с изображениями не требуется. Ниже отделены документированные механизмы от рекомендаций.

## Что делают другие сервисы

### Google Gemini 4 Hydrogen

Hydrogen — настоящее название модели Google, не ошибка в названии: официальная карточка **Gemini 4 Hydrogen** перечисляет `application/pdf` среди поддерживаемых форматов. Это мультимодальная модель, а не только OCR-сервис. [Google: Gemini 4 Hydrogen](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-hydrogen).

Google прямо описывает подготовку PDF: страницы рендерятся в изображения; по умолчанию встроенный текст PDF извлекается вместе с изображениями. Параметры обработки позволяют выбирать `page_image`, `page_text` или оба слоя, а также страницы и разрешение. Таким образом, клиент передаёт один PDF, но модель получает подготовленное представление его страниц. Примеры документации используют `gemini-4-hydrogen`. Это подтверждённое поведение сервиса; внутреннее устройство весов и энкодеров из этих документов не следует. [Google: Document understanding, Technical details и Page options](https://aistudio.google.com/docs/document-processing).

### Mistral OCR и Document AI

OCR API принимает PDF как URL, Base64 data URL или загруженный файл; это отдельный контракт `/v1/ocr`. Базовый ответ содержит результаты OCR по страницам и структурную информацию. [Mistral: OCR processor](https://docs.mistral.ai/studio/document-processing/basic-ocr).

**Document Annotations** предоставляет удобный PDF → заданный JSON, но документация раскрывает несколько внутренних стадий: сначала OCR, затем его Markdown и первые восемь выделенных областей изображений передаются vision-capable LMM вместе со схемой. Предусмотрены JSON Schema, Pydantic/Zod и дополнительный prompt. Поэтому один HTTP-запрос к этому сервису не означает один inference без OCR. [Mistral: Annotations, How it Works](https://docs.mistral.ai/studio/document-processing/annotations#how-it-works).

**Document QnA** тоже явно описан как OCR → анализ языковой моделью. Внешне это chat completion с `document_url`, в том числе Base64 PDF, а внутри — документный pipeline. Публичные документы не дают оснований утверждать, что существует отдельная подключаемая «PDF-голова» Mistral, совместимая с нашим Qwen. [Mistral: Document AI QnA](https://docs.mistral.ai/studio/document-processing/document-qna).

## Что есть в ik_llama и LiteLLM

В самом репозитории ik_llama web UI уже есть PDF-подготовка через PDF.js: `convertPDFToImage` рендерит страницы в PNG, `convertPDFToText` извлекает текст. Вызывающий код выбирает изображения при `pdfAsImage && modelSupportsVision`, иначе текст. Это конкретный пример того, как интерфейс принимает PDF поверх inference, работающего с другими типами входа. Наличие этого кода в upstream не подтверждает, что именно этот UI развёрнут у нас. [Обработка PDF](https://github.com/ikawrakow/ik_llama.cpp/blob/main/examples/server/webui_llamacpp/src/lib/utils/pdf-processing.ts), [выбор пути](https://github.com/ikawrakow/ik_llama.cpp/blob/main/examples/server/webui_llamacpp/src/lib/utils/convert-files-to-extra.ts).

Мультимодальный projector/encoder преобразует изображение в представление для языковой модели. Его роль отличается от разбора PDF-контейнера, шрифтов и рендеринга страниц. Подключение `mmproj` само по себе не добавляет обработчик `file` в HTTP API. [llama.cpp: multimodal support](https://github.com/ggml-org/llama.cpp/blob/master/tools/mtmd/README.md).

LiteLLM описывает PDF-вход для конкретных провайдеров и функцию `supports_pdf_input`; документация не обещает универсальную растеризацию PDF для любого OpenAI-compatible backend. Поддержка формата на одном маршруте не переносится автоматически на `qwen-cpu-3.8`. [LiteLLM: PDF Input](https://docs.litellm.ai/docs/completion/document_understanding).

## Локальный эксперимент

В текущей сессии проверен production LiteLLM, алиас `qwen-cpu-3.8`, `/chat/completions`. Синтетический двухстраничный PDF с текстовым слоем и такой же PDF со сканами передавались как `content[].type=file` / `file_data`. Оба запроса вернули HTTP 500 с `unsupported content[].type` примерно за 2,7 секунды. Те же две страницы в `image_url` одним сообщением дали правильные реквизиты, обе позиции, сумму, валюту и независимые контрольные коды обеих страниц за 131 секунду.

Источник этих наблюдений — артефакты эксперимента текущей сессии в `/tmp/hbk-pdf-probe/`: `probe.py`, `text-response.json`, `scanned-response.json`, `image-control-response.json`. Они временные и не входят в репозиторий. JSON-ответ контрольного запроса был проверен по всем запрошенным значениям; это не проверка строгого schema mode или tool calling.

Эксперимент подтверждает отказ **конкретного API-пути с конкретным форматом запроса** и работоспособность чтения изображений. Он не доказывает невозможность добавить PDF-поддержку серверу и не измеряет качество боевых документов или среднюю скорость.

## Предлагаемое решение

Сохранить для клиента вход «документ», а подготовку скрыть за адаптером: PDF → упорядоченные изображения страниц (при необходимости также нативный текст) → одна сессия Qwen с read-only инструментами → структурированный результат. Рендеринг PDF не является OCR и не требует отдельной модели. Такой адаптер можно разместить в приложении или общем inference gateway; первый вариант использует уже существующий в проекте `pdftoppm`, второй делает PDF-вход доступным нескольким клиентам. Это рекомендация на основе перечисленных источников, а не утверждение о готовой возможности текущего gateway.

Для приложения это сохраняет согласованную цель: убрать отдельную генерацию OCR/Markdown, а извлечение и классификацию выполнять в одной модели. Полезно отдельно измерить разрешение страниц, стоимость vision-prefill и повторное использование контекста при tool calling: PDF-обёртка сама по себе не устранит наблюдавшиеся 131 секунду анализа.

Изменение затронет решения о двух проходах в [ADR-0024](../adr/0024-ai-ingestion-mastra-two-pass-ocr-durable-hitl.md) и внешнем OCR в [ADR-0032](../adr/0032-docling-pass1-transcription-sidecar.md). Эти ADR пока не изменены; необходимость подготовки PDF не требует сохранять старый OCR-проход.

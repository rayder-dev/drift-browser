//! Interface strings for the few pages Rust renders itself — the error page,
//! the crashed-tab page and the malware/phishing warning. Everything else is
//! translated in the frontend (`src/i18n`); this is the same idea, keyed by
//! the English text, for the handful of documents that never load it.

use tauri::{AppHandle, Manager};

use crate::settings::storage::{resolved_ui_language, SettingsState};

/// Whether the interface is currently in Russian.
pub fn russian(app: &AppHandle) -> bool {
    let state = app.state::<SettingsState>();
    let settings = state.settings.lock();
    resolved_ui_language(&settings) == "ru"
}

/// `en` in the interface language. Strings missing from the table stay in
/// English rather than disappearing.
pub fn tr(russian: bool, en: &'static str) -> &'static str {
    if !russian {
        return en;
    }
    RU.iter()
        .find(|(english, _)| *english == en)
        .map(|(_, ru)| *ru)
        .unwrap_or(en)
}

const RU: &[(&str, &str)] = &[
    ("This site can't be found", "Сайт не найден"),
    (
        "No server answers to that address. Check the spelling, or the site may no longer exist.",
        "По этому адресу не отвечает ни один сервер. Проверьте, правильно ли он написан, – или сайта больше нет.",
    ),
    ("Address not found", "Адрес не найден"),
    ("This site can't be reached", "Не удаётся открыть сайт"),
    (
        "The server refused the connection. It may be down, or something on your network is blocking it.",
        "Сервер отклонил соединение. Возможно, он не работает или что-то в вашей сети его блокирует.",
    ),
    ("Connection refused", "Соединение отклонено"),
    ("This site took too long to answer", "Сайт слишком долго не отвечает"),
    (
        "The connection was open but nothing came back in time. The server may be overloaded.",
        "Соединение установлено, но ответа так и не пришло. Возможно, сервер перегружен.",
    ),
    ("Timed out", "Время ожидания истекло"),
    ("You appear to be offline", "Похоже, нет подключения к интернету"),
    (
        "There's no working network connection right now. Check your Wi-Fi or cable and try again.",
        "Сейчас нет работающего подключения к сети. Проверьте Wi-Fi или кабель и попробуйте ещё раз.",
    ),
    ("No connection", "Нет подключения"),
    ("The connection was interrupted", "Соединение прервано"),
    (
        "The server closed the connection before the page finished loading.",
        "Сервер закрыл соединение, не дождавшись окончания загрузки страницы.",
    ),
    ("Connection reset", "Соединение сброшено"),
    ("This site's security certificate isn't valid", "У сайта недействительный сертификат безопасности"),
    (
        "Drift couldn't verify that this is the real site, so the connection was stopped before any data was sent.",
        "Drift не смог убедиться, что это настоящий сайт, поэтому соединение остановлено до отправки каких-либо данных. Если это сайт российского банка или госуслуг, ему может быть нужен корневой сертификат Минцифры – его устанавливают в Windows с портала Госуслуг.",
    ),
    ("Certificate not trusted", "Сертификат не вызывает доверия"),
    ("This site redirected too many times", "Сайт перенаправляет слишком много раз"),
    (
        "The address kept pointing somewhere else without ever arriving. Clearing this site's cookies often fixes it.",
        "Адрес всё время перенаправлял куда-то ещё и так никуда и не привёл. Часто помогает удалить cookie этого сайта.",
    ),
    ("Redirect loop", "Бесконечное перенаправление"),
    ("Your proxy needs a sign-in", "Прокси-сервер требует входа"),
    (
        "The network proxy asked for credentials before letting this request through.",
        "Прокси-сервер сети запросил учётные данные, прежде чем пропустить этот запрос.",
    ),
    ("Proxy sign-in required", "Нужен вход на прокси"),
    ("This page didn't load", "Страница не загрузилась"),
    (
        "Something went wrong on the way to this site. Trying again often works.",
        "По пути к сайту что-то пошло не так. Часто помогает просто попробовать ещё раз.",
    ),
    ("Load failed", "Ошибка загрузки"),
    ("Try again", "Попробовать снова"),
    (
        "A small game while you wait: a bird between clouds. Space or a click lifts it.",
        "Игра, пока вы ждёте: птичка между облаками. Пробел или клик поднимает её.",
    ),
    ("Space or click – take off", "Пробел или клик – взлёт"),
    ("Crashed – Space or click to fly again", "Разбился – пробел или клик, чтобы ещё раз"),
    ("Best", "Рекорд"),
    ("Open anyway (unsafe)", "Всё равно открыть (небезопасно)"),
    (
        "This page is not secure: a password typed here can be intercepted.",
        "Страница не защищена: пароль, введённый здесь, могут перехватить.",
    ),
    ("Got it", "Понятно"),
    ("Developer Tools", "Инструменты разработчика"),
    ("Inspect", "Просмотреть код"),
    ("Go back", "Назад"),
    ("This page stopped running", "Страница перестала работать"),
    (
        "The process drawing this tab exited unexpectedly, so the page is gone. Reloading usually brings it straight back.",
        "Процесс, отображавший эту вкладку, неожиданно завершился, и страница пропала. Обычно помогает просто перезагрузить её.",
    ),
    ("Renderer stopped", "Процесс отображения остановлен"),
    ("Warning: suspicious site", "Внимание: подозрительный сайт"),
    ("Deceptive site ahead", "Впереди опасный сайт"),
    (
        "This site was flagged as known malware or phishing",
        "Этот сайт отмечен как известный источник вирусов или фишинга",
    ),
    (
        "matches an entry in a locally downloaded list of known-malicious domains. It may try to steal information or install harmful software.",
        "есть в скачанном на этот компьютер списке известных вредоносных доменов. Он может попытаться украсть ваши данные или установить вредоносную программу.",
    ),
    ("Back to safety", "Вернуться в безопасное место"),
    ("Continue anyway", "Всё равно продолжить"),
    (
        "This check ran entirely on your device – nothing about this page was sent anywhere.",
        "Проверка прошла полностью на вашем компьютере – ничего об этой странице никуда не отправлялось.",
    ),
    ("This port is blocked", "Этот порт заблокирован"),
    ("Drift doesn't open addresses on this port: it's reserved for other kinds of services, and letting pages reach it could be misused.", "Drift не открывает адреса на этом порту: он предназначен для других служб, и доступ к нему со страниц может быть использован во вред."),
    ("Port not allowed", "Порт запрещён"),
    ("This site can't provide a secure connection", "Сайт не может обеспечить защищённое соединение"),
    ("It uses encryption that is outdated or broken, so Drift couldn't set up a safe connection to it. Nothing was sent.", "Он использует устаревшее или неисправное шифрование, поэтому Drift не смог установить с ним безопасное соединение. Ничего не было отправлено."),
    ("Secure connection failed", "Ошибка защищённого соединения"),
    ("This site sent nothing back", "Сайт ничего не прислал"),
    ("The server accepted the connection, then closed it without sending a page. The problem is most likely on the site's side.", "Сервер принял соединение и закрыл его, так и не прислав страницу. Скорее всего, проблема на стороне сайта."),
    ("Empty response", "Пустой ответ"),
    ("The site sent a broken response", "Сайт прислал повреждённый ответ"),
    ("What came back couldn't be read as a page. This is most likely a fault on the site's side.", "Полученный ответ не удалось прочитать как страницу. Скорее всего, это ошибка на стороне сайта."),
    ("Invalid response", "Некорректный ответ"),
    ("Can't connect through your proxy or VPN", "Не удаётся подключиться через прокси или VPN"),
    ("The proxy or VPN set up on this computer isn't answering. Check that it's running, or switch it off and try again.", "Прокси или VPN, настроенный на этом компьютере, не отвечает. Проверьте, что он запущен, или отключите его и попробуйте снова."),
    ("Proxy unavailable", "Прокси недоступен"),
    ("Your network changed", "Сеть изменилась"),
    ("The connection switched networks while the page was loading. Trying again usually works.", "Пока страница загружалась, подключение переключилось на другую сеть. Обычно помогает попробовать снова."),
    ("Network changed", "Сеть изменилась"),
    ("This file can't be found", "Файл не найден"),
    ("There's no file at that location. It may have been moved, renamed or deleted.", "По этому пути нет файла. Возможно, его переместили, переименовали или удалили."),
    ("File not found", "Файл не найден"),
    ("Drift can't open this file", "Drift не может открыть этот файл"),
    ("Windows didn't allow access to it.", "Windows не разрешила к нему доступ."),
    ("Access denied", "Доступ запрещён"),
    ("Your administrator has blocked this page", "Администратор заблокировал эту страницу"),
    ("A policy set on this computer or network doesn't allow opening it.", "Политика, заданная на этом компьютере или в сети, не разрешает её открывать."),
    ("Blocked by policy", "Заблокировано политикой"),
    ("This page refused to open here", "Страница отказалась открываться здесь"),
    ("The site asked browsers not to show this page this way, so Drift didn't.", "Сайт попросил браузеры не показывать эту страницу таким образом, и Drift не стал."),
    ("Refused by the site", "Отказ сайта"),
    ("This page needs your form sent again", "Для этой страницы нужно снова отправить форму"),
    ("It came from a form you submitted. Trying again sends that form a second time – be careful if it was a payment or an order.", "Она получена из отправленной вами формы. Повторная попытка отправит форму ещё раз – будьте осторожны, если это был платёж или заказ."),
    ("Form resubmission", "Повторная отправка формы"),
    ("This address isn't valid", "Неверный адрес"),
    ("It isn't written the way a web address should be. Check it for typos.", "Он записан не так, как должен выглядеть веб-адрес. Проверьте, нет ли опечаток."),
    ("Invalid address", "Неверный адрес"),
    ("This address can't be reached", "Адрес недоступен"),
    ("Nothing on your network leads to it. Check your connection, or whether the address is right.", "В вашей сети нет пути к этому адресу. Проверьте подключение и правильность адреса."),
    ("Address unreachable", "Адрес недоступен"),
    ("This page doesn't exist", "Такой страницы нет"),
    ("The site is there, but has nothing at this address. The link may be old, or the page was removed.", "Сайт работает, но по этому адресу ничего нет. Возможно, ссылка устарела или страницу удалили."),
    ("You don't have access to this page", "У вас нет доступа к этой странице"),
    ("The site refused to show it to you. You may need to sign in, or the page is private.", "Сайт отказался её показывать. Возможно, нужно войти в аккаунт, или страница закрыта."),
    ("Too many requests", "Слишком много запросов"),
    ("The site is limiting how often it can be visited. Wait a minute and try again.", "Сайт ограничивает частоту посещений. Подождите минуту и попробуйте снова."),
    ("The site's server didn't answer", "Сервер сайта не ответил"),
    ("A server on the way to the site got no reply from it. This is usually temporary.", "Промежуточный сервер не получил ответа от сайта. Обычно это временно."),
    ("The site is temporarily unavailable", "Сайт временно недоступен"),
    ("It may be down for maintenance or overloaded. Try again in a few minutes.", "Возможно, на нём идут технические работы или он перегружен. Попробуйте через несколько минут."),
    ("The site ran into a problem", "На сайте произошла ошибка"),
    ("Something broke on the site's own server. It isn't your connection – try again in a little while.", "Что-то сломалось на сервере самого сайта. Дело не в вашем подключении – попробуйте чуть позже."),
    ("The site couldn't handle this request", "Сайт не смог обработать запрос"),
    ("It answered with an error and nothing to show. Trying again, or going back, usually helps.", "Он ответил ошибкой и ничего не показал. Обычно помогает попробовать снова или вернуться назад."),
    ("There was no route to the server at all. It may be down, or the address leads nowhere from your network.", "До сервера вообще нет пути. Возможно, он не работает или из вашей сети этот адрес никуда не ведёт."),
    ("Server unreachable", "Сервер недоступен"),
    ("The connection was cut off", "Соединение оборвано"),
    ("Something stopped the connection partway through – often a firewall, an antivirus or a VPN.", "Что-то прервало соединение на полпути – чаще всего брандмауэр, антивирус или VPN."),
    ("Connection aborted", "Соединение прервано"),
    ("This site's security certificate has expired", "Срок действия сертификата сайта истёк"),
    ("It was only valid until a date that has passed, so Drift can't confirm this is the real site. If your computer's clock is wrong, correct it and try again.", "Он действовал только до уже прошедшей даты, поэтому Drift не может подтвердить, что это настоящий сайт. Если на компьютере неправильно выставлены дата и время, исправьте их и попробуйте снова."),
    ("Certificate expired", "Сертификат просрочен"),
    ("This site's security certificate was revoked", "Сертификат сайта отозван"),
    ("The authority that issued it has withdrawn it, so it can no longer be trusted. Nothing was sent.", "Выдавший его центр сертификации отозвал его, поэтому доверять ему больше нельзя. Ничего не было отправлено."),
    ("Certificate revoked", "Сертификат отозван"),
    ("This certificate belongs to a different site", "Сертификат выдан другому сайту"),
    ("The site presented a certificate made out to another address. Someone may be pretending to be it, so the connection was stopped.", "Сайт предъявил сертификат, выданный на другой адрес. Возможно, кто-то выдаёт себя за него, поэтому соединение остановлено."),
    ("Wrong certificate", "Чужой сертификат"),
    ("Your certificate wasn't accepted", "Ваш сертификат не принят"),
    ("The site asked for a personal certificate, and the one offered from this computer has a problem. Check it in Windows' certificate settings.", "Сайт запросил личный сертификат, а с тем, что предложен с этого компьютера, что-то не так. Проверьте его в настройках сертификатов Windows."),
    ("Client certificate error", "Ошибка клиентского сертификата"),
    ("This site needs you to sign in", "Сайт требует войти"),
    ("It asked for a username and password before it would show the page.", "Прежде чем показать страницу, он запросил имя пользователя и пароль."),
    ("Sign-in required", "Требуется вход"),
    ("Something unexpected went wrong", "Произошла непредвиденная ошибка"),
    ("The page stopped loading for a reason the engine didn't explain. Trying again often works.", "Страница перестала загружаться по причине, которую движок не объяснил. Часто помогает попробовать снова."),
    ("Unexpected error", "Непредвиденная ошибка"),
    ("Error", "Ошибка"),
    ("Open link in new tab", "Открыть ссылку в новой вкладке"),
    ("Open link in new window", "Открыть ссылку в новом окне"),
    ("Open link in incognito window", "Открыть ссылку в окне инкогнито"),
    ("Search the web for", "Найти в интернете"),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn english_passes_through_and_russian_is_looked_up() {
        assert_eq!(tr(false, "Try again"), "Try again");
        assert_eq!(tr(true, "Try again"), "Попробовать снова");
        assert_eq!(tr(true, "not in the table"), "not in the table");
    }

    #[test]
    fn every_entry_is_listed_once() {
        let mut seen = std::collections::HashSet::new();
        for (en, _) in RU {
            assert!(seen.insert(*en), "duplicate entry: {en}");
        }
    }
}

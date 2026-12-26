// Всё, что меняется от компании к компании. Цвета и шрифты: brand.css. Картинки: logo.png, logo-print.png, header.jpg и ../app/logo.png.
window.BRAND = {
  company: 'Company',               // название: заголовок вкладки, Excel, PDF, имена файлов
  menuName: 'Sürət nəzarəti',       // имя апса в меню Wialon, его видит тот, кто открыл страницу не из Wialon
  id: 'company-speed',              // латиницей, у каждой компании свой: под ним браузер хранит настройки
  hosts: ['wialon.example.com'],    // адрес Wialon без https://. К другим серверам апс не подключится. Для Wialon Hosting: 'hosting.wialon.com', 'hst-api.wialon.com'
  languages: ['az', 'ru', 'en'],    // какие кнопки языков показать; первый язык основной
  defaults: { limit: 80, minutes: 2, speed: 'gps' },  // порог км/ч, минимальная длительность, чем считать: 'gps' или 'can'
  plates: true,                     // номера вида 90-AA-101 рисовать азербайджанским номерным знаком
  limitField: 'speed_limit_own',    // произвольное поле машины в Wialon, где хранится её личный порог
  canParams: ['param2801', 'param2832'],  // параметры скорости CAN, если у машины нет датчика скорости
};
